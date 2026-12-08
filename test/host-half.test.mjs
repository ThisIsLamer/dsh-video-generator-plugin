/**
 * Host-half smoke test for the wan-video plugin (v1.1 protocol).
 * Mocks ctx services, runs a local server that emulates the LiteLLM-routed
 * OpenAI Videos API (multipart create, model list), and drives the plugin's
 * fetch routes end to end.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const HOME = await mkdtemp(join(tmpdir(), 'wv-home-'))
process.env.DSH_HOME = HOME

// ------------------------------------------------------------ mock ctx ----

const routes = new Map()
const disposers = []
const credentials = new Map()

const ctx = {
  logger: { warn: (...args) => console.warn('[ctx.warn]', ...args) },
  fiber: { entry: undefined },
  get: name => undefined,
  effect(fn, label) {
    const dispose = fn()
    disposers.push({ dispose, label })
    return dispose
  },
  connection: {
    fetch: {
      register: route => {
        if (routes.has(route.path)) throw new Error('duplicate route ' + route.path)
        routes.set(route.path, route)
        return async () => { routes.delete(route.path) }
      },
    },
  },
  credentials: {
    async resolve(ref) { return credentials.has(ref) ? { value: credentials.get(ref), source: 'store' } : undefined },
    async describe(ref) {
      return credentials.has(ref)
        ? { configured: true, source: 'store', writable: true, masked: 'sk-…key' }
        : { configured: false, writable: true }
    },
    async set(ref, value) { credentials.set(ref, value) },
    async unset(ref) { credentials.delete(ref) },
  },
  llm: {
    calls: [],
    stream(options) {
      assert.ok(options.provider && options.model, 'llm stream needs provider/model')
      ctx.llm.calls.push(options.system)
      const isTranslation = options.system.includes('You are a translator.')
      const isNegative = options.system.includes('negative prompt')
      if (!isTranslation) {
        assert.match(options.system, /MUST be written in English only/, 'improve prompt must demand English output')
      }
      const userText = options.messages[0].content[0].text
      assert.equal(options.messages[0].role, 'user')
      // The language rule must also travel inside the user message, not only the system slot.
      if (isTranslation) {
        assert.match(userText, /Text:\n/, 'translation pass wraps the text')
      } else {
        assert.match(userText, /MUST be written in English only/, 'instruction embedded in the user message')
        assert.match(userText, /Draft:\n/, 'draft follows the instruction')
      }
      async function* generate() {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        // First pass: the model ignores the rule and answers in Russian (user-reported bug).
        // Translation fallback: plain English.
        const first = isNegative ? 'размыто, низкое качество, дрожание камеры' : 'Кошка смотрит на бабочку, кинематографично'
        const answer = isTranslation ? (ctx.llm.calls[0].includes('negative prompt') ? 'blurry, low quality, motion jitter' : 'A cinematic improved prompt.') : first
        yield { type: 'text-delta', index: 0, text: answer }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
      return generate()
    },
  },
}

apply(ctx, {})
console.log('registered routes:', [...routes.keys()].length)

// ------------------------------------------------- fake upstream server ----

const FAKE_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const FAKE_MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 1, 2, 3, 4, 5, 6, 7, 8])
let pollCount = 0
let createCount = 0
const JOB_IDS = new Set(['job-abc_123', 'job-def_456', 'job-bad_789'])
let lastCreateForm = null

const upstream = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://upstream')
  const auth = request.headers.authorization ?? ''
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = Buffer.concat(chunks)

  if (url.pathname === '/reference.png') {
    response.setHeader('content-type', 'image/png')
    response.end(FAKE_PNG)
    return
  }
  response.setHeader('content-type', 'application/json')
  if (auth !== 'Bearer sk-test-1234567890') {
    response.statusCode = 401
    response.end(JSON.stringify({ detail: 'bad key' }))
    return
  }
  if (request.method === 'POST' && url.pathname === '/videos') {
    assert.match(request.headers['content-type'] ?? '', /^multipart\/form-data/, 'create must be multipart')
    const form = await new Request('http://upstream/videos', {
      method: 'POST', headers: request.headers, body,
    }).formData()
    lastCreateForm = form
    assert.equal(form.get('model'), 'wan2.2-i2v')
    assert.equal(form.get('num_inference_steps'), '4', 'steps always sent')
    const file = form.get('input_reference')
    assert.ok(file instanceof File, 'input_reference is a file part')
    assert.equal(Buffer.from(await file.arrayBuffer()).equals(FAKE_PNG), true, 'reference bytes intact')
    createCount += 1
    response.end(JSON.stringify({ id: createCount === 1 ? 'job-abc_123' : createCount === 2 ? 'job-def_456' : 'job-bad_789', object: 'video', status: 'queued', progress: 0 }))
    return
  }
  const jobId = url.pathname.startsWith('/videos/') ? url.pathname.slice('/videos/'.length).replace(/\/content$/, '') : null
  if (request.method === 'GET' && jobId === 'job-bad_789') {
    response.end(JSON.stringify({ id: jobId, status: 'failed', progress: 0, error: { message: 'Model generation failed. Error from scheduler: Error executing request 6955700d: ' } }))
    return
  }
  if (request.method === 'GET' && jobId !== null && JOB_IDS.has(jobId) && !url.pathname.endsWith('/content')) {
    pollCount += 1
    response.end(JSON.stringify(pollCount >= 2
      ? { id: jobId, status: 'completed', progress: 100 }
      : { id: jobId, status: 'in_progress', progress: 42 }))
    return
  }
  if (request.method === 'GET' && jobId !== null && url.pathname.endsWith('/content')) {
    response.setHeader('content-type', 'video/mp4')
    response.end(FAKE_MP4)
    return
  }
  if (request.method === 'GET' && url.pathname === '/models') {
    // LiteLLM-style list: many chat models plus the wan row.
    response.end(JSON.stringify({
      object: 'list',
      data: [
        { id: 'auto', object: 'model', owned_by: 'openai' },
        { id: 'qwen4-35b-a3b', object: 'model', mode: 'chat' },
        { id: 'wan2.2-i2v', object: 'model', mode: 'video_generation' },
      ],
    }))
    return
  }
  if (request.method === 'DELETE' && url.pathname === url.pathname.startsWith('/videos/') && JOB_IDS.has(url.pathname.slice('/videos/'.length)) ? url.pathname : '/videos/job-abc_123') {
    response.end(JSON.stringify({ id: 'job-abc_123', status: 'queued' }))
    return
  }
  response.statusCode = 404
  response.end(JSON.stringify({ detail: 'no route' }))
})

await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
const upstreamPort = upstream.address().port

// ----------------------------------------------------------- route calls ----

function makeRequest(path, init = {}) {
  return new Request(`http://host/api/wan-video/${path}`, { ...init, headers: { 'content-type': 'application/json' } })
}

async function callRoute(path, init) {
  const route = routes.get(`/api/wan-video/${path.split('?')[0]}`)
  assert.ok(route !== undefined, `route ${path} registered`)
  assert.ok(route.methods.includes(init?.method ?? 'GET'), `method allowed for ${path}`)
  return route.fetch(makeRequest(path, init))
}

// 1. settings: point the plugin at the fake upstream and set the key.
let response = await callRoute('settings', {
  method: 'POST',
  body: JSON.stringify({ baseUrl: `http://127.0.0.1:${upstreamPort}` }),
})
let data = await response.json()
assert.equal(response.status, 200)
assert.equal(data.state.settings.baseUrl, `http://127.0.0.1:${upstreamPort}`)
assert.equal(data.state.settings.model, 'wan2.2-i2v', 'model defaults to wan2.2-i2v')
console.log('✔ settings saved (in-memory), model default ok')

response = await callRoute('key', { method: 'POST', body: JSON.stringify({ value: 'sk-test-1234567890' }) })
data = await response.json()
assert.equal(data.configured, true)
console.log('✔ key stored')

// 2. state picks the wan row out of a multi-model list.
response = await callRoute('state')
data = await response.json()
assert.equal(data.modelInfo.id, 'wan2.2-i2v')
assert.equal(data.modelInfo.taskType, 'video_generation')
const { readFileSync: readPkg } = await import('node:fs')
const packageVersion = JSON.parse(readPkg(new URL('../package.json', import.meta.url), 'utf8')).version
assert.equal(data.version, packageVersion, 'state reports the running host version')
const clientSource = readPkg(new URL('../client.js', import.meta.url), 'utf8')
assert.ok(clientSource.includes(`const CLIENT_VERSION = '${packageVersion}'`), 'client version constant matches package.json')
console.log('✔ state selects the wan model from the list')

// 3. validation failures surface as JSON errors.
response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: '' }) })
assert.equal(response.status, 400)
response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'x', numFrames: 80 }) })
assert.equal(response.status, 400)
console.log('✔ prompt / frame-count validation')

response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'x', referenceUrl: 'javascript:alert(1)' }) })
assert.equal(response.status, 400)
console.log('✔ bad reference rejected:', (await response.json()).error.message)

response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'x', referenceUrl: `http://127.0.0.1:${upstreamPort}/missing.png` }) })
assert.equal(response.status, 400)
console.log('✔ undownloadable reference rejected:', (await response.json()).error.message)

// model-required error when the setting is cleared.
await callRoute('settings', { method: 'POST', body: JSON.stringify({ model: '' }) })
response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'x', referenceUrl: `http://127.0.0.1:${upstreamPort}/reference.png` }) })
assert.equal(response.status, 400)
assert.match((await response.json()).error.message, /model is required/)
await callRoute('settings', { method: 'POST', body: JSON.stringify({ model: 'wan2.2-i2v' }) })
console.log('✔ missing model rejected')

// 4. generate (URL reference, host downloads it) → poll → auto-save.
response = await callRoute('generate', {
  method: 'POST',
  body: JSON.stringify({
    prompt: 'A cat watches a butterfly',
    size: '832x480',
    numFrames: 97,
    steps: 4,
    seed: 7,
    negativePrompt: 'blurry',
    referenceUrl: `http://127.0.0.1:${upstreamPort}/reference.png`,
    enableUpscaling: true,
    upscalingScale: 2,
    extra: { lora: { name: 'test' } },
  }),
})
data = await response.json()
assert.equal(response.status, 200)
assert.equal(data.job.id, 'job-abc_123')
assert.equal(lastCreateForm.get('seed'), '7')
assert.equal(lastCreateForm.get('negative_prompt'), 'blurry')
assert.equal(lastCreateForm.get('lora'), '{"name":"test"}', 'extra merged as form fields')
console.log('✔ generate accepted (multipart, URL reference downloaded)')

response = await callRoute('job?id=job-abc_123')
data = await response.json()
assert.equal(data.job.status, 'in_progress')

response = await callRoute('job?id=job-abc_123')
data = await response.json()
assert.equal(data.job.status, 'completed')
assert.ok(data.saved.file.endsWith('.mp4'))
console.log('✔ completed and auto-saved to', data.saved.file)

// 5. inline data-URI reference also works and is saved beside the video.
response = await callRoute('generate', {
  method: 'POST',
  body: JSON.stringify({
    prompt: 'inline reference test',
    referenceUrl: `data:image/png;base64,${FAKE_PNG.toString('base64')}`,
  }),
})
data = await response.json()
assert.equal(data.job.id, 'job-def_456')
response = await callRoute('job?id=job-def_456')
data = await response.json()
assert.equal(data.job.status, 'completed')
assert.ok(data.saved.refFile.endsWith('.ref.png'), 'inline reference saved')
console.log('✔ inline data-URI reference saved beside video')

// 5b. A failed generation is a job failure, never a "generated but not saved" save error.
response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'scheduler crash', referenceUrl: `data:image/png;base64,${FAKE_PNG.toString('base64')}` }) })
data = await response.json()
assert.equal(data.job.id, 'job-bad_789')
response = await callRoute('job?id=job-bad_789')
data = await response.json()
assert.equal(data.job.status, 'failed')
assert.equal(data.saveError, undefined, 'failed job carries no save error')
assert.equal(data.saved, undefined)
response = await callRoute('state')
data = await response.json()
assert.notEqual(data.activeJobId, 'job-bad_789', 'failed job is not reported as active')
console.log('✔ failed generation is not reported as a save error')

// 6. library + file serving.
response = await callRoute('library')
data = await response.json()
assert.equal(data.entries.length, 2)
const entry = data.entries[0]
assert.equal(entry.present, true)
assert.equal(entry.model, 'wan2.2-i2v')
console.log('✔ library lists', data.entries.length, 'entries')

const fileRoute = routes.get('/api/wan-video/file')
response = await fileRoute.fetch(new Request(`http://host/api/wan-video/file?name=${encodeURIComponent(entry.file)}`))
assert.equal(response.status, 200)
assert.equal(response.headers.get('content-type'), 'video/mp4')
assert.ok(Buffer.from(await response.arrayBuffer()).equals(FAKE_MP4))
console.log('✔ file served whole')

response = await fileRoute.fetch(new Request(`http://host/api/wan-video/file?name=${encodeURIComponent(entry.file)}`, {
  headers: { range: 'bytes=0-3' },
}))
assert.equal(response.status, 206)
console.log('✔ file served with range')

// 6b. Deleting a library entry removes its record, video, and reference — and nothing else.
{
  const { readdir } = await import('node:fs/promises')
  const libraryDir = join(HOME, 'wan-videos')
  const before = (await (await callRoute('library')).json()).entries
  const victim = before[0]
  response = await callRoute('library/delete', { method: 'POST', body: JSON.stringify({ file: '../../etc/passwd' }) })
  assert.equal(response.status, 400, 'traversal rejected')
  response = await callRoute('library/delete', { method: 'POST', body: JSON.stringify({ file: 'missing.mp4' }) })
  assert.equal(response.status, 404, 'unknown file is 404')
  response = await callRoute('library/delete', { method: 'POST', body: JSON.stringify({ file: victim.file }) })
  data = await response.json()
  assert.equal(response.status, 200)
  assert.equal(data.entries.length, before.length - 1)
  const files = await readdir(libraryDir)
  assert.equal(files.includes(victim.file), false, 'video removed')
  if (victim.refFile !== undefined) assert.equal(files.includes(victim.refFile), false, 'reference removed')
  for (const other of data.entries) assert.ok(files.includes(other.file), 'other videos kept')
  console.log('✔ library delete removes one entry and its files only')
}

// 7. improve prompt through the fake llm.
response = await callRoute('improve', {
  method: 'POST',
  body: JSON.stringify({ prompt: 'Кошка смотрит на бабочку', provider: 'deepseek-official', model: 'deepseek-v4-flash' }),
})
data = await response.json()
assert.equal(response.status, 200)
assert.equal(data.text, 'A cinematic improved prompt.')
assert.equal(/[А-Яа-яЁё]/.test(data.text), false, 'final text has no Cyrillic')
assert.equal(ctx.llm.calls.length, 2, 'Russian first answer triggered the translation fallback')
assert.match(ctx.llm.calls[1], /translator/, 'second call is the plain translator')
console.log('✔ improve prompt forces English via translation fallback')

// Negative-prompt improvement uses its own system prompt and the same fallback.
ctx.llm.calls.length = 0
response = await callRoute('improve', {
  method: 'POST',
  body: JSON.stringify({ prompt: 'размыто, дрожание камеры', provider: 'deepseek-official', model: 'deepseek-v4-flash', kind: 'negative' }),
})
data = await response.json()
assert.equal(response.status, 200)
assert.equal(data.text, 'blurry, low quality, motion jitter')
assert.match(ctx.llm.calls[0], /negative prompt/, 'negative kind selects the negative system prompt')
assert.equal(ctx.llm.calls.length, 2, 'Russian negative answer also triggers the fallback')
console.log('✔ negative prompt improvement forces English terms')

// 8. missing key produces a clear error.
await ctx.credentials.unset('WAN_VIDEOS_API_KEY')
response = await callRoute('generate', { method: 'POST', body: JSON.stringify({ prompt: 'cat' }) })
assert.equal(response.status, 401)
console.log('✔ missing key reported')

// ----------------------------------------------------------------- done ----

for (const disposer of disposers) await disposer.dispose?.()
upstream.close()
console.log('\nall host-half checks passed')
