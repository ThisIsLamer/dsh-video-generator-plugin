# Wan video — a DeepSeek Harness plugin for video generation

[English](README.md) | [Русский](README.ru.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds a
**Wan video** panel to the web GUI's left sidebar: generate videos from a prompt and a
reference image on any endpoint that speaks the
[OpenAI Videos API](https://docs.sglang.io/docs/sglang-diffusion/api/openai_api.md) —
for example a Wan 2.2 I2V model served by SGLang behind a LiteLLM gateway.

![Wan video panel — completed video and library](docs/screenshots/done-en-light.png)

## Features

- **Sidebar panel in the Harness style** — themed with the host's design tokens,
  light and dark, localized (English / Russian).
- **Image-to-video** — attach the required first frame by file upload, drag-and-drop,
  or image URL (URLs are downloaded once on the host, so no CORS is needed); the
  image's aspect ratio carries into the video. The served pipeline implements I2V
  only, so the panel keeps the image mandatory.
- **Draft and improved prompts** — write the description (and the negative prompt) in any
  language; “Improve” fills separate English fields, and generation sends the improved
  field when filled, otherwise the draft. Both fields stay editable and persist.
- **Improve prompt** — one button rewrites your draft through any model configured in
  your Harness; the model is picked from the live model catalog and remembered.
  The result always comes back in **English** (translated when needed) — the video
  model understands English best. The negative prompt has its own improve button
  that turns it into comma-separated English terms; a host-side fallback
  re-translates any answer that still contains Cyrillic.
- **Every generation parameter the endpoint understands**:
  - size: `832x480` (fast) / `1280x720` (quality) presets or custom `W×H`
  - duration: 4 s / 5 s presets (97 / 121 frames at 24 fps) or a custom frame count (`4n+1`)
  - inference steps: 4 — the server's distilled LoRA is trained for exactly 4 steps, so
    other values cause flicker and color artifacts (a custom value stays available with
    a warning); `guidance_scale` 1.0 is sent for the distilled model
  - seed, negative prompt
  - MP4 encoding preset (`x264_preset`), output quality, ×2–×4 upscaling
  - a free-form **extra request JSON** field merged into the request as-is
    (e.g. a per-request LoRA selection)
- **Persistent form** — every field (prompt, negative prompt, reference image, size,
  duration, steps, seed, advanced options) survives panel switches, page reloads,
  and browser restarts; a two-click reset button clears it all.
- **Live job follow-up** — status and denoising progress while polling; the job id
  survives a page reload, and the host keeps polling in the background so a finished
  video is saved even if you closed the tab. Jobs can be cancelled while queued or
  running.
- **Reference preparation** — the first frame is re-encoded to the video size in high
  quality (PNG for lossless sources, JPEG q=0.95 otherwise), and a small or heavily
  compressed upload is flagged, because a poor reference is the main cause of
  flicker and wrong colors.
- **Local library** — every completed video downloads automatically into a folder on
  the host (default `~/.dsh/wan-videos`), together with its reference image and a JSON
  index; the panel lists them with playback, download, and delete (two-click confirm) actions, so nothing is lost
  even though files on the generation server are short-lived.
- **Secrets stay on the host** — the API key is stored in the Harness credential store
  and never reaches the browser; all panel operations travel through host-side routes.

![Generating — live progress](docs/screenshots/running-en-light.png)

## Requirements

- DeepSeek Harness with the web GUI (profile `web`).
- An OpenAI-Videos-compatible endpoint and an API key for it. Defaults target
  `https://llm.iaas.store/v1` with model `wan2.2-i2v`; both are configurable.

## Install

**From this repository:** open **Plugins → Add plugin** in the Harness web GUI and
enter this repository's URL, or clone it and pass the local directory.

**From a local directory:** clone, then **Plugins → Add plugin** → choose the directory.

After installation the **Wan video** entry appears in the left sidebar (next to
Plugins / Schedules). If it does not appear immediately, reload the page.

## Setup

1. Open the **Wan video** panel and press **Settings**.
2. Set the **Base URL** (default `https://llm.iaas.store/v1`) and **Model**
   (default `wan2.2-i2v`).
3. Paste the **API key** and press **Save key** — it is stored in the host's credential
   store (`WAN_VIDEOS_API_KEY`).
4. Optionally change the **Save directory** — where finished videos are kept.

## Usage

1. Write a prompt (or press **Improve prompt** and let a Harness model rewrite it).
2. Attach the reference image — the first frame of the video.
3. Pick size, duration, steps; optionally open **Advanced** for encoding, quality,
   upscaling, and extra request JSON.
4. Press **Generate video** and watch the progress; the finished video appears with a
   player, its saved path, and a download button, and joins the library below.

![Settings](docs/screenshots/settings-en-light.png)

## How it works

The bundle is a dual-half Cordis plugin:

| File | Role |
|---|---|
| `index.js` | Host half: registers `/api/wan-video/*` routes on the Connection fetch registry (owner-peer only), talks to the videos endpoint, stores the key via `ctx.credentials`, persists settings through the config editor, streams prompt improvement through `ctx.llm`, and auto-saves finished jobs with a background poller. |
| `client.js` | Browser half: registers the `main`-slot page and the sidebar entry, renders the panel with the host's theme tokens and locale service, and calls the host routes. |
| `cordis.patch.yml` | Loader row for the profile. |
| `locale/`, `docs/`, `icon.svg` | Plugin Manager metadata, detail document, and artwork. |

Settings persist into the plugin's profile row; the API key lives in the credential
store; job ids are opaque gateway-minted strings used verbatim.

## Notes and limits

- Wan endpoints generate strictly one video at a time; parallel requests queue.
- Native output is capped at 720p — use the upscaling option for more.
- Job metadata lives on the endpoint's server and does not survive its restart.
- The screenshots above show the real panel; the video in them was genuinely
  generated by `wan2.2-i2v` during this plugin's live end-to-end test.

## Development

```sh
node test/host-half.test.mjs   # host-half smoke test against a mock videos endpoint
```

## License

[MIT](LICENSE)
