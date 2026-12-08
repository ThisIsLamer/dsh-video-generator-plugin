# Wan video

Generate videos from a reference image and a prompt on the Wan 2.2 I2V model
served through the OpenAI Videos API (`POST /videos` → `GET /videos/{id}` →
`GET /videos/{id}/content`), for example behind a LiteLLM gateway such as
`https://llm.iaas.store/v1` with the model `wan2.2-i2v`.

## Setup

1. Install this bundle, then open the **Wan video** entry in the left sidebar.
2. In **Connection**, set the Base URL (default `https://llm.iaas.store/v1`),
   the model (default `wan2.2-i2v`), paste the API key and press **Save key** —
   the key is stored in the Harness credential store on the host and never
   reaches the browser.
3. Optionally change the save directory (default
   `$DSH_HOME/wan-videos`, i.e. `~/.dsh/wan-videos`); every finished video is
   written there together with `library.json` and stays after restarts.

## What the panel does

- **Image to video.** Attach the first frame — required, because the served
  Wan pipeline only implements I2V — by uploading a file (or drag-and-drop) or
  pasting an image URL; URL images are downloaded once on the host, so the
  image host needs no CORS. The image's aspect ratio carries into the video. The gateway's
  model list is read from `/models` and the served model is shown in the header.
- **Draft and improved fields.** The description and the negative prompt each have a draft
  field (any language) and an improved field (English); generation sends the improved field
  when it is not empty, otherwise the draft.
- **Improve prompt.** One button rewrites the draft through any model
  configured in this Harness; the model is picked from the live model catalog,
  and the choice is remembered. The improved prompt always comes back in
  **English** — translated when the draft was written in another language —
  because the video model understands English best. If the model still answers in the draft's language, the host runs one automatic plain-translation pass, so the prompt handed to Wan is always English. The negative prompt has its own improve button that rewrites it as a comma-separated line of concise English terms.
- **Every generation parameter the endpoint understands**: size (presets
  832×480 fast / 1280×720 quality, or custom width×height), duration (4 s / 5 s
  presets mapped to 97 / 121 frames at 24 fps, or a custom frame count that
  must equal 4n+1), inference steps — 4, the count the server's distilled LoRA
  is trained for (other values flicker; a custom value stays available with a
  warning), with `guidance_scale` 1.0 for the distilled model — seed, negative prompt,
  MP4 encoding preset, output quality, ×2–×4 upscaling, and a free-form
  **extra request JSON** field merged into the request as-is (for example a
  per-request LoRA selection). Creation travels as a multipart form with the
  reference image in the `input_reference` part.
- **Live job follow-up.** The asynchronous job is polled with status and
  denoising progress; the job id survives a page reload, and the host keeps
  polling in the background so a finished video is saved even if the page was
  closed. Jobs can be cancelled while queued or running.
- **Persistent form.** Every field of the generate form — prompt, negative
  prompt, reference image, size, duration, steps, seed, advanced options — is
  kept in browser storage, so switching panels, leaving the page, or reloading
  loses nothing; a two-click **Reset form** button clears it all.
- **Reference preparation.** The first frame is re-encoded to the video size
  in high quality, and small or heavily compressed uploads are flagged — a poor
  reference is the main cause of flicker and wrong colors.
- **Local library.** Completed videos download automatically into the save
  directory right after completion — the endpoint keeps finished files only
  briefly — together with the reference image, and the library lists them with
  prompt, date, size, and playback, with download and delete actions (delete asks for a second click). Videos are served
  from disk by the host, so nothing is lost.

## Notes and limits

- The endpoint generates strictly one video at a time; parallel requests wait
  in its queue — the panel shows this hint above the generate button.
- Native output is capped at 720p; larger sizes need the upscaling option.
- Job metadata lives on the endpoint's server and does not survive its
  restart; an unknown job id is reported and cleared.
- Settings persist into this plugin's profile row; when the profile cannot
  store them the panel says so and keeps them for the current session.
- The API key is kept as the `WAN_VIDEOS_API_KEY` credential reference.
