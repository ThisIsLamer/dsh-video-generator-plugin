/**
 * Wan video generator, Host half.
 *
 * Bridges the browser panel to an OpenAI-Videos-compatible endpoint (SGLang
 * Wan2.2 I2V behind a LiteLLM passthrough) and to Harness services:
 *
 * - exact Fetch routes under `/api/wan-video/*` carry the panel's operations
 *   (only the authenticated owner Peer reaches them, enforced by Connection);
 * - the API key lives in the credential store, never in configuration;
 * - settings persist through the config editor into this plugin's profile row;
 * - "improve prompt" streams through the Harness LLM service with the
 *   provider/model the user picked from the live model catalog;
 * - completed jobs are downloaded and saved into a local folder together with
 *   a small JSON index, and a background poller auto-saves jobs the page no
 *   longer watches so finished videos are never lost.
 */

import { createReadStream, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'

/** Version of the host half actually running, read from the package on load. */
const HOST_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
})()

/** JSON error response usable from module-level helpers. */
const jsonFail = (status, message) => Response.json({ error: { message } }, { status })

/** Credential reference that stores the upstream API key. */
const CRED_REF = 'WAN_VIDEOS_API_KEY'

/** Prefix of every route this plugin registers on the shared API channel. */
const ROUTE = '/api/wan-video'

/** Library index file kept inside the save directory. */
const INDEX_FILE = 'library.json'

/** How often the background poller checks tracked jobs (ms). */
const AUTOSAVE_INTERVAL_MS = 10_000

/** Maximum accepted prompt characters. */
const MAX_PROMPT_LENGTH = 4000

/** Maximum accepted reference image (data URI or URL) characters. */
const MAX_REFERENCE_LENGTH = 20_000_000

/** Maximum decoded reference image bytes. */
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024

const X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo']
const OUTPUT_QUALITIES = ['maximum', 'high', 'medium', 'low', 'default']

/** Services required before this plugin loads. */
export const inject = ['connection', 'llm', 'credentials']

/**
 * Host plugin body.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {Record<string, unknown>} [config] - row config from the profile patch.
 */
export function apply(ctx, config = {}) {
  const settings = resolveSettings(config)

  /** Upstream jobs this host watches for auto-save, keyed by job id. */
  const tracked = new Map()

  // ---------------------------------------------------------------- routes --

  const json = (data, status = 200) => Response.json(data, { status })
  const fail = (status, message) => json({ error: { message } }, status)

  /** A route handler never throws: failures settle as JSON error responses. */
  const guarded = handler => async request => {
    try {
      return await handler(request)
    } catch (error) {
      if (error instanceof UpstreamError) return fail(error.status, error.message)
      ctx.logger.warn('wan-video: route failed: %s', messageOf(error))
      return fail(500, messageOf(error))
    }
  }

  const routes = [
    {
      path: `${ROUTE}/state`, methods: ['GET'], requestBody: 'buffered',
      fetch: guarded(async () => json(await buildState(ctx, settings, tracked))),
    },
    {
      path: `${ROUTE}/settings`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const changes = {}
        if (body.baseUrl !== undefined) {
          if (!/^https?:\/\/.+/i.test(String(body.baseUrl).trim())) throw badRequest('base URL must be an http(s) URL')
          changes.baseUrl = String(body.baseUrl).trim().replace(/\/+$/, '')
        }
        if (body.model !== undefined) changes.model = optionalString(body.model, 'model')
        if (body.saveDir !== undefined) {
          const dir = expandHome(optionalString(body.saveDir, 'saveDir'))
          if (dir !== '' && !isAbsolute(dir)) throw badRequest('save directory must be an absolute path')
          changes.saveDir = dir
        }
        if (body.size !== undefined) {
          if (!/^\d{2,5}x\d{2,5}$/.test(String(body.size))) throw badRequest('size must look like 832x480')
          changes.size = String(body.size)
        }
        if (body.numFrames !== undefined) changes.numFrames = intIn(body.numFrames, 'numFrames', 9, 1001, 4)
        if (body.steps !== undefined) changes.steps = intIn(body.steps, 'steps', 1, 50)
        if (body.improveProvider !== undefined) changes.improveProvider = optionalString(body.improveProvider, 'improveProvider')
        if (body.improveModel !== undefined) changes.improveModel = optionalString(body.improveModel, 'improveModel')
        const persisted = await persistConfig(ctx, changes)
        Object.assign(settings, changes)
        return json({ persisted, state: await buildState(ctx, settings, tracked) })
      }),
    },
    {
      path: `${ROUTE}/key`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const value = body.value
        if (value === null || value === undefined || String(value) === '') {
          await ctx.credentials.unset(CRED_REF)
        } else {
          if (typeof value !== 'string' || value.trim().length < 8) throw badRequest('API key looks too short')
          await ctx.credentials.set(CRED_REF, value.trim())
        }
        return json(await describeKey(ctx))
      }),
    },
    {
      path: `${ROUTE}/models`, methods: ['GET'], requestBody: 'buffered',
      fetch: async () => {
        try {
          return json(await fetchModelInfo(ctx, settings))
        } catch (error) {
          return json({ error: { message: messageOf(error) } }, 502)
        }
      },
    },
    {
      path: `${ROUTE}/generate`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
        if (prompt.length === 0 || prompt.length > MAX_PROMPT_LENGTH) throw badRequest(`prompt must be 1…${MAX_PROMPT_LENGTH} characters`)
        const { params, form } = await buildUpstreamRequest(ctx, settings, body, prompt)
        const job = await upstreamJson(ctx, settings, '/videos', { method: 'POST', body: form })
        if (typeof job?.id !== 'string') throw badRequest('upstream returned no job id')
        tracked.set(job.id, {
          request: params,
          reference: params.reference,
          prompt,
          saved: undefined,
          saveError: undefined,
          createdAt: Date.now(),
        })
        return json({ job })
      }),
    },
    {
      path: `${ROUTE}/job`, methods: ['GET'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const id = jobIdFromUrl(request)
        let job
        try {
          job = await upstreamJson(ctx, settings, `/videos/${id}`, { method: 'GET' })
        } catch (error) {
          if (error instanceof UpstreamError && error.status === 404) {
            tracked.delete(id)
            return json({ job: { id, status: 'unknown' } })
          }
          throw error
        }
        const entry = tracked.get(id)
        if (job?.status === 'completed' && entry !== undefined && entry.saved === undefined && entry.saveError === undefined) {
          try {
            await ensureSaved(ctx, settings, id, entry)
          } catch (error) {
            entry.saveError = messageOf(error)
          }
        }
        if (job?.status === 'failed' && entry !== undefined) entry.failed = true
        return json({ job, saved: entry?.saved, saveError: job?.status === 'completed' ? entry?.saveError : undefined })
      }),
    },
    {
      path: `${ROUTE}/job/delete`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const id = validateJobId(body.id)
        try {
          await upstreamJson(ctx, settings, `/videos/${id}`, { method: 'DELETE' })
        } catch (error) {
          if (!(error instanceof UpstreamError) || error.status !== 404) throw error
        }
        tracked.delete(id)
        return json({ deleted: true })
      }),
    },
    {
      path: `${ROUTE}/save`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const id = validateJobId(body.id)
        let entry = tracked.get(id)
        if (entry === undefined) {
          const job = await upstreamJson(ctx, settings, `/videos/${id}`, { method: 'GET' })
          if (job?.status !== 'completed') throw badRequest('job is not completed yet')
          entry = { request: {}, prompt: typeof body.prompt === 'string' ? body.prompt : '', saved: undefined, saveError: undefined, createdAt: Date.now() }
          tracked.set(id, entry)
        }
        if (entry.saveError !== undefined) throw badRequest(`earlier save attempt failed: ${entry.saveError}`)
        await ensureSaved(ctx, settings, id, entry)
        return json({ entry: entry.saved })
      }),
    },
    {
      path: `${ROUTE}/library`, methods: ['GET'], requestBody: 'buffered',
      fetch: guarded(async () => json({ entries: await listLibrary(ctx, settings) })),
    },
    {
      path: `${ROUTE}/library/delete`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const file = typeof body.file === 'string' ? body.file : ''
        if (!LIBRARY_FILE.test(file) || file.includes('..')) throw badRequest('invalid file name')
        const removed = await deleteLibraryEntry(settings, file)
        if (removed === undefined) return fail(404, 'video not found in the library')
        return json({ deleted: true, entries: await listLibrary(ctx, settings) })
      }),
    },
    {
      path: `${ROUTE}/file`, methods: ['GET', 'HEAD'], requestBody: 'buffered',
      fetch: guarded(async request => serveLibraryFile(ctx, settings, request)),
    },
    {
      path: `${ROUTE}/improve`, methods: ['POST'], requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request)
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
        if (prompt.length === 0 || prompt.length > MAX_PROMPT_LENGTH) throw badRequest(`prompt must be 1…${MAX_PROMPT_LENGTH} characters`)
        const provider = typeof body.provider === 'string' ? body.provider : settings.improveProvider
        const model = typeof body.model === 'string' ? body.model : settings.improveModel
        if (!provider || !model) throw badRequest('choose a model for prompt improvement first')
        const kind = body.kind === 'negative' ? 'negative' : 'prompt'
        const text = await improvePrompt(ctx, prompt, provider, model, kind, request.signal)
        return json({ text })
      }),
    },
  ]

  for (const route of routes) {
    ctx.effect(() => ctx.connection.fetch.register(route), `wan-video: ${route.path} route`)
  }

  // ------------------------------------------------------------- poller -----

  let polling = false
  const timer = setInterval(() => {
    if (polling || tracked.size === 0) return
    polling = true
    void pollTrackedJobs(ctx, settings, tracked).catch(error => {
      ctx.logger.warn('wan-video: background poll failed: %s', messageOf(error))
    }).finally(() => { polling = false })
  }, AUTOSAVE_INTERVAL_MS)
  ctx.effect(() => () => { clearInterval(timer) }, 'wan-video: auto-save poller')
}

// ---------------------------------------------------------------- settings --

/** Resolved defaults for every tunable this plugin owns. */
function resolveSettings(config) {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return {
    baseUrl: str(config.baseUrl, 'https://llm.iaas.store/v1'),
    model: str(config.model, 'wan2.2-i2v'),
    saveDir: str(config.saveDir, join(home, 'wan-videos')),
    size: str(config.size, '832x480'),
    numFrames: int(config.numFrames, 81),
    steps: int(config.steps, 4),
    improveProvider: str(config.improveProvider, ''),
    improveModel: str(config.improveModel, ''),
  }
}

function str(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function int(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function optionalString(value, field) {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`)
  return value.trim()
}

function intIn(value, field, min, max, multipleOf) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${field} must be an integer between ${min} and ${max}`)
  if (multipleOf !== undefined && (n - 1) % multipleOf !== 0) throw badRequest(`${field} must equal 4n+1 (${min}…${max} stepping by 4)`)
  return n
}

function expandHome(dir) {
  if (dir === '~') return homedir()
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return join(homedir(), dir.slice(2))
  return dir
}

/** Persist changed fields into this plugin's profile row through the config editor. */
async function persistConfig(ctx, changes) {
  const entry = ctx.fiber.entry
  const editor = ctx.get('configEditor')
  if (entry === undefined || editor === undefined) return false
  await editor.edit(entry, current => ({ ...current, ...changes }))
  return true
}

// ------------------------------------------------------------------ state --

async function buildState(ctx, settings, tracked) {
  const active = [...tracked.entries()].find(([, value]) => value.saved === undefined && value.saveError === undefined && value.failed !== true)
  let modelInfo = null
  try {
    modelInfo = await fetchModelInfo(ctx, settings)
  } catch {
    modelInfo = null
  }
  return {
    version: HOST_VERSION,
    settings: { ...settings },
    key: await describeKey(ctx),
    modelInfo,
    activeJobId: active?.[0] ?? null,
  }
}

async function describeKey(ctx) {
  const info = await ctx.credentials.describe(CRED_REF)
  return {
    configured: Boolean(info?.configured),
    source: info?.source,
    writable: Boolean(info?.writable),
    masked: info?.masked,
  }
}

/** Model info from the upstream models list, cached briefly per base URL and model. */
let modelInfoCache = { at: 0, baseUrl: '', model: '', value: null }

async function fetchModelInfo(ctx, settings) {
  const fresh = modelInfoCache.baseUrl === settings.baseUrl && modelInfoCache.model === settings.model
    && Date.now() - modelInfoCache.at < 60_000
  if (fresh && modelInfoCache.value !== null) return modelInfoCache.value
  const data = await upstreamJson(ctx, settings, '/models', { method: 'GET' })
  const listed = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []
  // A gateway's list carries every served model; the Wan row is the configured
  // model itself, then any id mentioning wan, then any video-capable row.
  const row = listed.find(entry => entry?.id === settings.model)
    ?? listed.find(entry => typeof entry?.id === 'string' && /wan/i.test(entry.id))
    ?? listed.find(entry => entry?.mode === 'video_generation' || Array.isArray(entry?.supported_task_types))
  const value = row === undefined ? null : {
    id: row.id,
    taskType: row.task_type ?? row.mode ?? null,
    supportedTaskTypes: row.supported_task_types ?? (row.mode !== undefined ? [row.mode] : []),
    numGpus: row.num_gpus ?? row.numGpus ?? null,
    ditPrecision: row.dit_precision ?? row.ditPrecision ?? null,
    vaePrecision: row.vae_precision ?? row.vaePrecision ?? null,
    pipelineName: row.pipeline_name ?? row.pipelineName ?? null,
  }
  modelInfoCache = { at: Date.now(), baseUrl: settings.baseUrl, model: settings.model, value }
  return value
}

// ---------------------------------------------------------------- upstream --

class UpstreamError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function badRequest(message) {
  return new UpstreamError(400, message)
}

function messageOf(error) {
  const text = error instanceof Error ? error.message : String(error)
  return typeof text === 'string' && text.trim() !== '' ? text : 'unknown error'
}

async function readJson(request) {
  try {
    return await request.json()
  } catch {
    throw badRequest('request body must be JSON')
  }
}

async function upstreamFetch(ctx, settings, path, init = {}) {
  const hit = await ctx.credentials.resolve(CRED_REF)
  if (hit === undefined) throw new UpstreamError(401, 'the Wan API key is not configured — add it in the panel settings')
  const url = settings.baseUrl + path
  // A FormData body carries its own multipart boundary; a forced JSON header would corrupt it.
  const isForm = typeof FormData === 'function' && init.body instanceof FormData
  let response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        authorization: `Bearer ${hit.value}`,
        ...(isForm ? {} : { 'content-type': 'application/json' }),
        ...(init.headers ?? {}),
      },
      signal: init.signal,
    })
  } catch (error) {
    throw new UpstreamError(502, `cannot reach ${settings.baseUrl}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return response
}

async function upstreamJson(ctx, settings, path, init) {
  const response = await upstreamFetch(ctx, settings, path, init)
  const text = await response.text()
  let data = undefined
  try {
    data = text === '' ? undefined : JSON.parse(text)
  } catch {
    data = undefined
  }
  if (!response.ok) {
    // FastAPI validation errors carry structured details; surface them instead of
    // collapsing to a bare status line, and never produce an empty message.
    const parts = [
      typeof data?.detail === 'string' ? data.detail : undefined,
      typeof data?.error?.message === 'string' ? data.error.message : undefined,
      typeof data?.message === 'string' ? data.message : undefined,
      data?.detail !== undefined && typeof data?.detail !== 'string'
        ? JSON.stringify(data.detail).slice(0, 300)
        : undefined,
    ].filter(part => typeof part === 'string' && part.trim() !== '')
    const message = parts[0] ?? `upstream answered HTTP ${response.status}`
    throw new UpstreamError(response.status === 401 || response.status === 403 ? response.status : 502, message)
  }
  return data
}

/**
 * Resolve the reference image the request carries: an inline data URI decodes
 * directly, an http(s) URL is downloaded once on the host so the browser never
 * needs CORS on the image host.
 * @returns {{ kind: 'none' }} | {{ kind: 'inline', bytes: Buffer, mediaType: string }} | {{ kind: 'url', url: string }}
 */
async function prepareReference(value) {
  if (value === undefined || value === null || value === '') return { kind: 'none' }
  if (typeof value !== 'string') throw badRequest('referenceUrl must be a string')
  const trimmed = value.trim()
  if (trimmed.length === 0) return { kind: 'none' }
  if (trimmed.length > MAX_REFERENCE_LENGTH) throw badRequest('reference image is too large')
  const inline = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(trimmed)
  if (inline !== null) {
    const bytes = Buffer.from(inline[2], 'base64')
    if (bytes.byteLength === 0) throw badRequest('reference image is empty')
    if (bytes.byteLength > MAX_REFERENCE_BYTES) throw badRequest('reference image is too large')
    return { kind: 'inline', bytes, mediaType: `image/${inline[1].toLowerCase()}` }
  }
  if (!/^https?:\/\/.+/i.test(trimmed)) throw badRequest('reference must be an image URL or a data:image URI')
  let response
  try {
    response = await fetch(trimmed, { signal: AbortSignal.timeout(30_000) })
  } catch (error) {
    throw badRequest(`cannot download the reference image: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw badRequest(`downloading the reference image answered HTTP ${response.status}`)
  const mediaType = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw badRequest('the reference image downloaded as empty')
  if (bytes.byteLength > MAX_REFERENCE_BYTES) throw badRequest('reference image is too large')
  if (!mediaType.startsWith('image/')) throw badRequest('the reference URL did not return an image')
  return { kind: 'inline', bytes, mediaType: mediaType === 'image/jpg' ? 'image/jpeg' : mediaType }
}

/** File extension for one image media type, used for saved reference files. */
function referenceExtension(mediaType) {
  if (mediaType === 'image/jpeg') return 'jpg'
  if (mediaType === 'image/svg+xml') return 'svg'
  return mediaType.replace(/^image\//, '').replace('+xml', '')
}

/** Assemble the upstream multipart request from settings and per-request overrides. */
async function buildUpstreamRequest(ctx, settings, body, prompt) {
  const size = body.size !== undefined && body.size !== '' ? String(body.size) : settings.size
  if (!/^\d{2,5}x\d{2,5}$/.test(size)) throw badRequest('size must look like 832x480')
  const numFrames = body.numFrames !== undefined ? intIn(body.numFrames, 'numFrames', 9, 1001, 4) : settings.numFrames
  // The endpoint's own default (50 steps) pairs badly with its distilled LoRA, so
  // the step count is always sent explicitly.
  const steps = body.steps !== undefined ? intIn(body.steps, 'steps', 1, 50) : settings.steps
  const seed = body.seed === undefined || body.seed === null || body.seed === '' ? undefined : intIn(body.seed, 'seed', 0, 2 ** 31 - 1)
  const negative = optionalString(body.negativePrompt, 'negativePrompt')
  const model = body.model !== undefined && body.model !== '' ? String(body.model) : settings.model
  if (model === '') throw badRequest('model is required — set it in the panel settings')
  const x264 = optionalString(body.x264Preset, 'x264Preset')
  if (x264 !== '' && !X264_PRESETS.includes(x264)) throw badRequest(`x264Preset must be one of ${X264_PRESETS.join(', ')}`)
  const outputQuality = optionalString(body.outputQuality, 'outputQuality')
  if (outputQuality !== '' && !OUTPUT_QUALITIES.includes(outputQuality)) throw badRequest(`outputQuality must be one of ${OUTPUT_QUALITIES.join(', ')}`)
  const upscale = body.enableUpscaling === true
  const upscaleScale = body.upscalingScale === undefined ? 2 : intIn(body.upscalingScale, 'upscalingScale', 2, 4)
  let extra = {}
  if (body.extra !== undefined && body.extra !== null) {
    if (typeof body.extra !== 'object' || Array.isArray(body.extra)) throw badRequest('extra must be a JSON object')
    extra = body.extra
  }
  const reference = await prepareReference(body.referenceUrl)

  // The plain parameter mirror kept for the library record; the reference image
  // itself travels only in the form.
  const params = {
    model,
    prompt,
    size,
    num_frames: numFrames,
    num_inference_steps: steps,
    guidance_scale: 1,
    ...(negative === '' ? {} : { negative_prompt: negative }),
    ...(seed === undefined ? {} : { seed }),
    ...(upscale ? { enable_upscaling: true, upscaling_scale: upscaleScale } : {}),
    ...(x264 === '' ? {} : { x264_preset: x264 }),
    ...(outputQuality === '' ? {} : { output_quality: outputQuality }),
    ...extra,
    ...(reference.kind === 'none' ? {} : { reference }),
  }

  const form = new FormData()
  form.set('model', model)
  form.set('prompt', prompt)
  form.set('size', size)
  form.set('num_frames', String(numFrames))
  form.set('num_inference_steps', String(steps))
  // The 4-step distilled LoRA is trained without classifier-free guidance.
  form.set('guidance_scale', '1.0')
  if (negative !== '') form.set('negative_prompt', negative)
  if (seed !== undefined) form.set('seed', String(seed))
  if (upscale) {
    form.set('enable_upscaling', 'true')
    form.set('upscaling_scale', String(upscaleScale))
  }
  if (x264 !== '') form.set('x264_preset', x264)
  if (outputQuality !== '') form.set('output_quality', outputQuality)
  for (const [key, value] of Object.entries(extra)) {
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  if (reference.kind === 'inline') {
    form.set('input_reference', new Blob([reference.bytes], { type: reference.mediaType }), `reference.${referenceExtension(reference.mediaType)}`)
  } else if (reference.kind === 'url') {
    form.set('reference_url', reference.url)
  }
  return { params, form }
}

function validateJobId(value) {
  // Gateway-minted ids are opaque base64-shaped strings (padding, dots, dashes
  // included) that must survive a URL path segment verbatim.
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.+=-]{1,512}$/.test(value)) throw badRequest('invalid job id')
  return value
}

function jobIdFromUrl(request) {
  const id = new URL(request.url).searchParams.get('id')
  return validateJobId(id)
}

// ------------------------------------------------------------------ jobs ----

async function pollTrackedJobs(ctx, settings, tracked) {
  for (const [id, entry] of [...tracked.entries()]) {
    if (entry.saved !== undefined || entry.saveError !== undefined || entry.failed === true) continue
    let job
    try {
      job = await upstreamJson(ctx, settings, `/videos/${id}`, { method: 'GET' })
    } catch (error) {
      if (error instanceof UpstreamError && error.status === 404) {
        tracked.delete(id)
        continue
      }
      continue
    }
    if (job?.status === 'completed') {
      try {
        await ensureSaved(ctx, settings, id, entry)
      } catch (error) {
        entry.saveError = messageOf(error)
      }
    } else if (job?.status === 'failed') {
      entry.failed = true
    }
  }
}

// ---------------------------------------------------------------- library --

/** Read the library index; a missing or corrupt file starts an empty library. */
async function readIndex(saveDir) {
  try {
    const text = await readFile(join(saveDir, INDEX_FILE), 'utf8')
    const data = JSON.parse(text)
    if (data?.version === 1 && Array.isArray(data.entries)) return data
  } catch {
    // Missing or unreadable index: an empty library is the honest answer.
  }
  return { version: 1, entries: [] }
}

function writeIndex(saveDir, index) {
  const target = join(saveDir, INDEX_FILE)
  const temporary = join(saveDir, `.${INDEX_FILE}.${randomUUID().slice(0, 8)}.tmp`)
  return writeFile(temporary, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
    .then(() => rename(temporary, target))
    .catch(async error => {
      try { await rename(temporary, target) } catch { /* the first rename already failed */ }
      throw error
    })
}

/** Tail promises of in-flight index writes, keyed by save directory. */
const indexWrites = new Map()

function updateIndex(saveDir, mutate) {
  // Serializes writes: every caller appends its update behind the previous one.
  const run = async () => {
    const index = await readIndex(saveDir)
    const next = mutate(index)
    if (next === index) return index
    await writeIndex(saveDir, next)
    return next
  }
  const previous = indexWrites.get(saveDir) ?? Promise.resolve()
  const next = previous.then(run, run)
  indexWrites.set(saveDir, next.catch(() => undefined))
  return next
}

async function ensureSaveDir(settings) {
  const dir = resolve(expandHome(settings.saveDir))
  await mkdir(dir, { recursive: true })
  return dir
}

/** Download one completed job and store it in the save directory. */
/** Save a completed job once; concurrent callers share the same in-flight save. */
function ensureSaved(ctx, settings, jobId, entry) {
  if (entry.saved !== undefined) return Promise.resolve(entry.saved)
  if (entry.saving === undefined) {
    entry.saving = saveJobVideo(ctx, settings, jobId, entry)
      .then(record => { entry.saved = record; return record })
      .finally(() => { entry.saving = undefined })
  }
  return entry.saving
}

async function saveJobVideo(ctx, settings, jobId, entry) {
  const dir = await ensureSaveDir(settings)
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const base = `wan-${stamp}-${randomUUID().slice(0, 8)}`
  const file = `${base}.mp4`
  const target = join(dir, file)

  const response = await upstreamFetch(ctx, settings, `/videos/${jobId}/content`, { method: 'GET' })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new UpstreamError(502, `downloading video failed (HTTP ${response.status}) ${text.slice(0, 200)}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw new UpstreamError(502, 'downloaded video is empty')
  await writeFile(target, bytes)

  // Keep the reference image beside the video when the request carried one.
  let refFile = undefined
  const reference = entry.reference
  if (reference?.kind === 'inline') {
    try {
      refFile = `${base}.ref.${referenceExtension(reference.mediaType)}`
      await writeFile(join(dir, refFile), reference.bytes)
    } catch {
      refFile = undefined
    }
  }

  const record = {
    file,
    ...(refFile === undefined ? {} : { refFile }),
    ...(reference?.kind === 'url' ? { referenceUrl: reference.url } : {}),
    jobId,
    prompt: entry.prompt,
    model: typeof entry.request?.model === 'string' ? entry.request.model : '',
    size: typeof entry.request?.size === 'string' ? entry.request.size : '',
    numFrames: typeof entry.request?.num_frames === 'number' ? entry.request.num_frames : null,
    steps: typeof entry.request?.num_inference_steps === 'number' ? entry.request.num_inference_steps : null,
    ...(typeof entry.request?.seed === 'number' ? { seed: entry.request.seed } : {}),
    ...(typeof entry.request?.negative_prompt === 'string' ? { negativePrompt: entry.request.negative_prompt } : {}),
    createdAt: new Date().toISOString(),
    bytes: bytes.byteLength,
  }
  await updateIndex(dir, index => {
    if (index.entries.some(existing => existing.jobId === jobId)) return index
    return { ...index, entries: [record, ...index.entries] }
  })
  return record
}

/** Library file names never contain path separators, so they stay inside the save directory. */
const LIBRARY_FILE = /^[\w][\w.-]{0,127}$/

/**
 * Remove one video from the library: its index record, the MP4, and the saved
 * reference image. Files not named by the record are never touched.
 * @returns the removed record, or undefined when the library has no such video.
 */
async function deleteLibraryEntry(settings, file) {
  const dir = resolve(expandHome(settings.saveDir))
  let removed
  await updateIndex(dir, index => {
    removed = index.entries.find(entry => entry?.file === file)
    if (removed === undefined) return index
    return { ...index, entries: index.entries.filter(entry => entry !== removed) }
  })
  if (removed === undefined) return undefined
  for (const name of [removed.file, removed.refFile]) {
    if (typeof name === 'string' && LIBRARY_FILE.test(name) && !name.includes('..')) {
      await rm(join(dir, name), { force: true })
    }
  }
  return removed
}

async function listLibrary(ctx, settings) {
  const dir = resolve(expandHome(settings.saveDir))
  let index
  try {
    index = await readIndex(dir)
  } catch {
    return []
  }
  const entries = []
  for (const record of index.entries) {
    if (typeof record?.file !== 'string') continue
    try {
      const info = await stat(join(dir, record.file))
      entries.push({ ...record, bytes: info.size, present: true })
    } catch {
      entries.push({ ...record, present: false })
    }
  }
  return entries
}

const MIME_BY_EXTENSION = new Map([
  ['.mp4', 'video/mp4'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
])

/** Serve one library file; names never contain separators, so they stay inside the save directory. */
async function serveLibraryFile(ctx, settings, request) {
  const url = new URL(request.url)
  const name = url.searchParams.get('name') ?? ''
  if (!/^[\w][\w.-]{0,127}$/.test(name) || name.includes('..')) throw badRequest('invalid file name')
  const dir = resolve(expandHome(settings.saveDir))
  const target = join(dir, name)
  let info
  try {
    info = await stat(target)
  } catch {
    return jsonFail(404, 'file not found')
  }
  if (!info.isFile()) return jsonFail(404, 'file not found')
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
  const type = MIME_BY_EXTENSION.get(extension) ?? 'application/octet-stream'

  const range = request.headers.get('range')
  const match = range !== null ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
  if (match !== null && type === 'video/mp4') {
    const start = match[1] === '' ? 0 : Number(match[1])
    const end = match[2] === '' ? info.size - 1 : Math.min(Number(match[2]), info.size - 1)
    if (start > end || start >= info.size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${info.size}` } })
    }
    return new Response(Readable.toWeb(createReadStream(target, { start, end })), {
      status: 206,
      headers: {
        'content-type': type,
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${info.size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'private, max-age=3600',
      },
    })
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: { 'content-type': type, 'content-length': String(info.size), 'accept-ranges': 'bytes' } })
  }
  return new Response(Readable.toWeb(createReadStream(target)), {
    status: 200,
    headers: {
      'content-type': type,
      'content-length': String(info.size),
      'accept-ranges': 'bytes',
      ...(url.searchParams.get('download') === '1' ? { 'content-disposition': `attachment; filename="${name}"` } : {}),
      'cache-control': 'private, max-age=3600',
    },
  })
}

// ---------------------------------------------------------------- improve --

const IMPROVE_SYSTEM = [
  'You are a prompt engineer for the Wan 2.2 text-to-video diffusion model.',
  'Your ONE job: rewrite the user\'s draft as a single vivid video-generation prompt.',
  'LANGUAGE RULE — this rule is absolute and overrides everything else:',
  'the Wan video model understands English far better than any other language,',
  'so your output MUST be written in English only, always.',
  'When the draft is written in Russian or any other language, fully translate every idea into natural, fluent English.',
  'Never write Cyrillic letters or any non-English words in your output.',
  'Describe the subject, its action, the environment, lighting, mood, camera movement, and visual style;',
  'prefer concrete cinematic language over abstract adjectives; keep the draft\'s intent.',
  'Answer with the improved English prompt itself and nothing else —',
  'no preamble, no quotes, no explanations, no remarks about language.',
].join(' ')

/** System prompt for the negative-prompt improver. */
const IMPROVE_NEGATIVE_SYSTEM = [
  'You prepare the negative prompt for the Wan 2.2 text-to-video diffusion model.',
  'A negative prompt lists what the video must NOT contain.',
  'Rewrite the user\'s draft as ONE comma-separated line of concise English terms',
  '(for example: blurry, low quality, distorted faces, text overlay, watermark, motion jitter).',
  'LANGUAGE RULE — this rule is absolute and overrides everything else:',
  'your output MUST be written in English only, always;',
  'when the draft is written in Russian or any other language, fully translate every idea into English.',
  'Never write Cyrillic letters or any non-English words in your output.',
  'Keep the draft\'s intent — drop nothing it means to avoid, add nothing it did not.',
  'Answer with the comma-separated English terms only — no preamble, no quotes, no explanations.',
].join(' ')

/** Instruction embedded in the user message, so the language rule reaches the
 *  model even when a gateway or adapter drops the system slot. */
const PROMPT_INSTRUCTION = [
  'Rewrite the draft below as one vivid video-generation prompt for the Wan 2.2 model.',
  'The output MUST be written in English only — when the draft is in Russian or any other language, fully translate it.',
  'Reply with nothing except the improved English prompt — no preamble, no quotes, no explanations.',
  '',
  'Draft:',
].join('\n')

/** Same, for the negative prompt. */
const NEGATIVE_INSTRUCTION = [
  'Rewrite the draft below as the negative prompt for the Wan 2.2 model: one comma-separated line of concise English terms describing what the video must NOT contain.',
  'The output MUST be written in English only — when the draft is in Russian or any other language, fully translate it.',
  'Reply with nothing except the comma-separated English terms — no preamble, no quotes, no explanations.',
  '',
  'Draft:',
].join('\n')

/** Fallback pass used only when the first answer still contains Cyrillic. */
const TRANSLATE_SYSTEM = [
  'You are a translator.',
  'Translate the user\'s text into plain English.',
  'Output ONLY the English translation — no preamble, no quotes, no explanations.',
].join(' ')

const TRANSLATE_INSTRUCTION = [
  'Translate the text below into plain English.',
  'Reply with nothing except the English translation — no preamble, no quotes, no explanations.',
  '',
  'Text:',
].join('\n')

/** One complete llm call returning its assembled text; failures become upstream errors. */
async function streamText(ctx, options) {
  let text = ''
  let finish = null
  for await (const chunk of ctx.llm.stream(Object.freeze(options))) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') finish = chunk
  }
  if (finish === null) throw new UpstreamError(502, 'the model produced no response')
  if (finish.reason.kind === 'error' || finish.reason.kind === 'aborted') {
    throw new UpstreamError(502, `prompt improvement ended with ${finish.reason.kind}: ${finish.reason.failure?.message ?? ''}`.trim())
  }
  if (finish.reason.kind !== 'stop') throw new UpstreamError(502, `prompt improvement ended with ${finish.reason.kind}`)
  const trimmed = text.trim()
  if (trimmed === '') throw new UpstreamError(502, 'the model returned an empty prompt')
  return trimmed
}

async function improvePrompt(ctx, prompt, provider, model, kind, signal) {
  const instruction = kind === 'negative' ? NEGATIVE_INSTRUCTION : PROMPT_INSTRUCTION
  let improved = await streamText(ctx, {
    provider,
    model,
    system: kind === 'negative' ? IMPROVE_NEGATIVE_SYSTEM : IMPROVE_SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text: `${instruction}\n${prompt}` }] }],
    temperature: 0.4,
    maxTokens: 700,
    purpose: 'wan-video-prompt-improve',
    ...(signal === undefined ? {} : { signal }),
  })
  // The model ignored the English rule and answered in the draft's language:
  // run one plain-translation pass so the panel never hands Wan Cyrillic text.
  if (/[А-Яа-яЁё]/.test(improved)) {
    improved = await streamText(ctx, {
      provider,
      model,
      system: TRANSLATE_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: `${TRANSLATE_INSTRUCTION}\n${improved}` }] }],
      temperature: 0,
      maxTokens: 700,
      purpose: 'wan-video-prompt-improve',
      ...(signal === undefined ? {} : { signal }),
    })
  }
  return improved
}
