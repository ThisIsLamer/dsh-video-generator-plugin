/**
 * Wan video generator, browser half.
 *
 * Registers the **Wan video** entry into the sidebar's panel list and the
 * management page it opens in the main column. The page writes a prompt (or
 * improves it through a Harness model picked from the live model catalog),
 * attaches a reference image for image-to-video, tunes every generation
 * parameter the upstream OpenAI-Videos-compatible endpoint understands, polls
 * the asynchronous job, and plays plus lists every video the Host saved on
 * disk. All state-changing operations travel through the Host's
 * `/api/wan-video/*` routes, so the API key never reaches the browser.
 */

window.__ModuleLoader__.load({
  id: '@local/wan-video',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const NS = 'wanVideo'
    /** Must equal package.json's version; the host reports its own in /state. */
    const CLIENT_VERSION = '1.4.0'
    const PANEL_ID = 'wan-video'
    const JOB_STORAGE_KEY = 'wan-video:activeJob'

    // ------------------------------------------------------------ locale ----

    const en = {
      'panel': 'Wan video',
      'title': 'Wan video',
      'subtitle': 'Generate videos from a prompt or an image, powered by Wan 2.2',
      'settings.title': 'Connection',
      'settings.baseUrl': 'Base URL',
      'settings.baseUrlHint': 'OpenAI-Videos-compatible endpoint, e.g. https://llm.iaas.store/v1',
      'settings.apiKey': 'API key',
      'settings.apiKeySet': 'Key is stored on the host',
      'settings.apiKeyMissing': 'Key is not set',
      'settings.apiKeySource': 'Key is stored on the host ({source})',
      'settings.apiKeyPlaceholder': 'sk-…',
      'settings.apiKeySave': 'Save key',
      'settings.apiKeyClear': 'Remove',
      'settings.model': 'Model override',
      'settings.modelHint': 'Required, e.g. wan2.2-i2v',
      'settings.saveDir': 'Save directory',
      'settings.saveDirHint': 'Absolute path on the host; generated videos are kept here',
      'settings.save': 'Save settings',
      'settings.saved': 'Settings saved',
      'settings.notPersisted': 'Saved for this session only — the profile could not store them',
      'settings.show': 'Settings',
      'settings.hide': 'Hide settings',
      'settings.keyUpdated': 'API key updated',
      'settings.modelBadge': 'Endpoint model',
      'settings.modelTask': 'Tasks',
      'settings.modelGpus': 'GPUs',
      'settings.modelPipeline': 'Pipeline',
      'settings.modelPrecision': 'Precision',
      'generate.title': 'New video',
      'generate.prompt': 'Prompt',
      'generate.promptPlaceholder': 'Describe the video: subject, action, environment, lighting, camera movement, style…',
      'generate.improve': 'Improve prompt',
      'generate.improving': 'Improving…',
      'generate.improveModel': 'Improvement model',
      'generate.improveModelHint': 'Chosen from the models configured in this Harness',
      'generate.improveError': 'Could not improve the prompt: {message}',
      'generate.improveEnglishHint': 'The improved prompt always comes back in English — the video model understands it best',
      'generate.promptHint': 'Write in any language — Russian is fine; the improved field below is sent when filled',
      'generate.promptImproved': 'Improved description',
      'generate.promptImprovedHint': 'Sent instead of the description above when not empty; the Improve button fills it',
      'generate.promptImprovedPlaceholder': 'Filled by “Improve prompt” — you can edit it; leave empty to send the description above',
      'generate.negativeImproved': 'Improved negative',
      'generate.negativeImprovedPlaceholder': 'Improved negative — sent instead when not empty',
      'generate.improveNegative': 'Improve negative',
      'generate.referenceRequired': 'This endpoint only generates image-to-video — attach a starting image above and try again',
      'generate.reset': 'Reset form',
      'generate.resetConfirm': 'Click again to reset',
      'generate.resetDone': 'Form cleared',
      'generate.reference': 'Reference image (image to video)',
      'generate.referenceHint': 'Required first frame — this endpoint only generates image-to-video. Aspect ratio carries into the video',
      'generate.referenceUpload': 'Choose image',
      'generate.referenceUrl': '…or paste an image URL',
      'generate.referenceUrlPlaceholder': 'https://example.com/image.jpg',
      'generate.referenceRemove': 'Remove image',
      'generate.referenceUseUrl': 'Use URL',
      'generate.referenceBadFile': 'That file is not an image',
      'generate.size': 'Size',
      'generate.sizeFast': '832×480 · fast',
      'generate.sizeQuality': '1280×720 · quality',
      'generate.sizeCustom': 'Custom',
      'generate.width': 'Width',
      'generate.height': 'Height',
      'generate.duration': 'Duration',
      'generate.durationCustom': 'Custom frames',
      'generate.framesHint': '{frames} frames · 24 fps · must equal 4n+1',
      'generate.steps': 'Steps',
      'generate.stepsFast': '4 · distilled LoRA (recommended)',
      'generate.stepsHint': 'The server runs a 4-step distilled LoRA: quality comes from a sharp reference image, not from more steps',
      'generate.stepsWarning': 'Only 4 steps match the current distilled LoRA — other values cause flicker and color artifacts',
      'generate.referenceInfo': '{width}×{height} · {size} — sent resized to the video size in high quality',
      'generate.referenceLowQuality': 'Low-quality reference (small or heavily compressed): expect flicker and wrong colors — use a sharper, larger image',
      'generate.stepsCustom': 'Custom',
      'generate.seed': 'Seed',
      'generate.seedPlaceholder': 'random',
      'generate.seedRandom': 'Randomize seed',
      'generate.negative': 'Negative prompt',
      'generate.negativePlaceholder': 'Optional: what to avoid in the video',
      'generate.advanced': 'Advanced',
      'generate.x264': 'MP4 encoding preset',
      'generate.outputQuality': 'Output quality',
      'generate.upscale': 'Upscale result',
      'generate.upscaleScale': 'Upscale factor',
      'generate.extra': 'Extra request JSON',
      'generate.extraHint': 'Merged into the request as-is, e.g. LoRA selection',
      'generate.submit': 'Generate video',
      'generate.generating': 'Generating…',
      'generate.queuedHint': 'One video at a time — parallel requests queue. The step count is always sent: the raw server default pairs badly with its fast LoRA.',
      'generate.error': 'Generation failed: {message}',
      'job.status.queued': 'Queued',
      'job.status.in_progress': 'Generating',
      'job.status.completed': 'Completed',
      'job.status.failed': 'Failed',
      'job.status.unknown': 'Unknown job',
      'job.progress': '{progress}%',
      'job.elapsed': '{seconds}s elapsed',
      'job.cancel': 'Cancel job',
      'job.cancelled': 'The job was cancelled',
      'job.saveError': 'The video was generated but could not be saved: {message}',
      'job.failed': 'The generation server failed the job: {message}',
      'job.serverFault': 'This text is exactly what the generation server returned — the cause after the last colon is empty on its side, so the traceback is only in its own logs. Ask the operator to restart the wan service.',
      'job.rawResponse': 'Raw server response',
      'job.failed': 'Generation failed',
      'job.savedTo': 'Saved to {path}',
      'job.download': 'Download',
      'job.resumed': 'Restored the job from your last visit',
      'job.gone': 'The endpoint no longer knows this job (it may have restarted)',
      'library.title': 'Library',
      'library.subtitle': 'Every video downloads from the endpoint right after completion (files there are short-lived) and is kept on the host',
      'library.empty': 'No videos yet — generate the first one above.',
      'library.refresh': 'Refresh',
      'library.missing': 'File is missing on disk',
      'library.download': 'Download',
      'library.delete': 'Delete',
      'library.deleteConfirm': 'Click again to delete',
      'library.deleting': 'Deleting…',
      'library.deleteError': 'Could not delete the video: {message}',
      'library.frames': '{frames} frames',
      'library.seconds': '{seconds}s',
      'common.error': 'Something went wrong: {message}',
      'common.retry': 'Retry',
      'common.unknownError': 'Unknown error',
      'common.hostOutdated': 'The plugin\'s host half is outdated ({host}, page is {client}): some actions will fail. Open Plugins, switch Wan video off and on again — or restart the harness.',
      'common.loading': 'Loading…',
      'common.close': 'Close',
    }

    const ru = {
      'panel': 'Wan видео',
      'title': 'Wan видео',
      'subtitle': 'Генерация видео по описанию или картинке на Wan 2.2',
      'settings.title': 'Подключение',
      'settings.baseUrl': 'Base URL',
      'settings.baseUrlHint': 'Эндпоинт, совместимый с OpenAI Videos API, например https://llm.iaas.store/v1',
      'settings.apiKey': 'API-ключ',
      'settings.apiKeySet': 'Ключ сохранён на сервере',
      'settings.apiKeyMissing': 'Ключ не задан',
      'settings.apiKeySource': 'Ключ хранится на сервере ({source})',
      'settings.apiKeyPlaceholder': 'sk-…',
      'settings.apiKeySave': 'Сохранить ключ',
      'settings.apiKeyClear': 'Удалить',
      'settings.model': 'Модель (переопределение)',
      'settings.modelHint': 'Обязателен, например wan2.2-i2v',
      'settings.saveDir': 'Папка для видео',
      'settings.saveDirHint': 'Абсолютный путь на сервере; сюда сохраняются все результаты',
      'settings.save': 'Сохранить настройки',
      'settings.saved': 'Настройки сохранены',
      'settings.notPersisted': 'Сохранено только на эту сессию — профиль не смог записать настройки',
      'settings.show': 'Настройки',
      'settings.hide': 'Скрыть настройки',
      'settings.keyUpdated': 'API-ключ обновлён',
      'settings.modelBadge': 'Модель эндпоинта',
      'settings.modelTask': 'Задачи',
      'settings.modelGpus': 'GPU',
      'settings.modelPipeline': 'Пайплайн',
      'settings.modelPrecision': 'Точность',
      'generate.title': 'Новое видео',
      'generate.prompt': 'Описание',
      'generate.promptPlaceholder': 'Опишите видео: субъект, действие, окружение, свет, движение камеры, стиль…',
      'generate.improve': 'Улучшить описание',
      'generate.improving': 'Улучшаю…',
      'generate.improveModel': 'Модель для улучшения',
      'generate.improveModelHint': 'Выбирается из моделей, настроенных в этом Harness',
      'generate.improveError': 'Не удалось улучшить описание: {message}',
      'generate.improveEnglishHint': 'Улучшенное описание всегда на английском — видео-модель понимает его лучше всего',
      'generate.promptHint': 'Пишите на любом языке — можно по-русски; при заполненном поле ниже отправляется оно',
      'generate.promptImproved': 'Улучшенное описание',
      'generate.promptImprovedHint': 'Отправляется вместо обычного, когда заполнено; кнопка «Улучшить описание» заполняет его',
      'generate.promptImprovedPlaceholder': 'Заполняется кнопкой «Улучшить описание» — можно править; пусто = отправится обычное',
      'generate.negativeImproved': 'Улучшенный негатив',
      'generate.negativeImprovedPlaceholder': 'Улучшенный негатив — отправляется вместо обычного, когда заполнено',
      'generate.improveNegative': 'Улучшить негатив',
      'generate.referenceRequired': 'Этот эндпоинт генерирует только по картинке (image-to-video) — приложите стартовый кадр выше и попробуйте ещё раз',
      'generate.reset': 'Сбросить всё',
      'generate.resetConfirm': 'Нажмите ещё раз для сброса',
      'generate.resetDone': 'Форма очищена',
      'generate.reference': 'Картинка-референс (image to video)',
      'generate.referenceHint': 'Обязательный стартовый кадр — эндпоинт генерирует только image-to-video. Аспект картинки переносится в видео',
      'generate.referenceUpload': 'Выбрать картинку',
      'generate.referenceUrl': '…или вставьте ссылку на картинку',
      'generate.referenceUrlPlaceholder': 'https://example.com/image.jpg',
      'generate.referenceRemove': 'Убрать картинку',
      'generate.referenceUseUrl': 'Использовать ссылку',
      'generate.referenceBadFile': 'Этот файл не картинка',
      'generate.size': 'Размер',
      'generate.sizeFast': '832×480 · быстро',
      'generate.sizeQuality': '1280×720 · качество',
      'generate.sizeCustom': 'Свой',
      'generate.width': 'Ширина',
      'generate.height': 'Высота',
      'generate.duration': 'Длительность',
      'generate.durationCustom': 'Своё число кадров',
      'generate.framesHint': '{frames} кадров · 24 fps · должно быть 4n+1',
      'generate.steps': 'Шаги',
      'generate.stepsFast': '4 · дистилл-LoRA (рекомендуется)',
      'generate.stepsHint': 'На сервере 4-шаговая дистилл-LoRA: качество даёт чёткая картинка-референс, а не больше шагов',
      'generate.stepsWarning': 'С текущей дистилл-LoRA подходят только 4 шага — другие значения дают мерцание и артефакты цвета',
      'generate.referenceInfo': '{width}×{height} · {size} — отправляется в размере видео в высоком качестве',
      'generate.referenceLowQuality': 'Слабый референс (маленький или сильно сжатый): будут мерцание и левые цвета — возьмите картинку чётче и крупнее',
      'generate.stepsCustom': 'Своё',
      'generate.seed': 'Seed',
      'generate.seedPlaceholder': 'случайный',
      'generate.seedRandom': 'Случайный seed',
      'generate.negative': 'Негативный промпт',
      'generate.negativePlaceholder': 'Необязательно: чего избегать в видео',
      'generate.advanced': 'Дополнительно',
      'generate.x264': 'Пресет кодирования MP4',
      'generate.outputQuality': 'Качество результата',
      'generate.upscale': 'Апскейл результата',
      'generate.upscaleScale': 'Множитель апскейла',
      'generate.extra': 'Дополнительный JSON запроса',
      'generate.extraHint': 'Добавляется в запрос как есть, например выбор LoRA',
      'generate.submit': 'Сгенерировать видео',
      'generate.generating': 'Генерирую…',
      'generate.queuedHint': 'Строго одно видео за раз — параллельные запросы ждут в очереди. Число шагов отправляется всегда: серверный дефолт плохо сочетается с быстрой LoRA.',
      'generate.error': 'Генерация не удалась: {message}',
      'job.status.queued': 'В очереди',
      'job.status.in_progress': 'Генерация',
      'job.status.completed': 'Готово',
      'job.status.failed': 'Ошибка',
      'job.status.unknown': 'Задача неизвестна',
      'job.progress': '{progress}%',
      'job.elapsed': 'прошло {seconds} с',
      'job.cancel': 'Отменить задачу',
      'job.cancelled': 'Задача отменена',
      'job.saveError': 'Видео сгенерировано, но не сохранилось: {message}',
      'job.failed': 'Сервер генерации не смог выполнить задачу: {message}',
      'job.serverFault': 'Это ровно тот текст, что вернул сервер генерации — причина после последнего двоеточия у него пустая, поэтому traceback есть только в его логах. Попросите оператора перезапустить wan-сервис.',
      'job.rawResponse': 'Сырой ответ сервера',
      'job.failed': 'Генерация не удалась',
      'job.savedTo': 'Сохранено в {path}',
      'job.download': 'Скачать',
      'job.resumed': 'Задача восстановлена после перезагрузки страницы',
      'job.gone': 'Эндпоинт больше не знает эту задачу (возможно, перезапустился)',
      'library.title': 'Библиотека',
      'library.subtitle': 'Каждое видео скачивается с эндпоинта сразу после завершения (там файлы живут недолго) и хранится на сервере',
      'library.empty': 'Пока нет ни одного видео — сгенерируйте первое выше.',
      'library.refresh': 'Обновить',
      'library.missing': 'Файл отсутствует на диске',
      'library.download': 'Скачать',
      'library.delete': 'Удалить',
      'library.deleteConfirm': 'Нажмите ещё раз для удаления',
      'library.deleting': 'Удаляю…',
      'library.deleteError': 'Не удалось удалить видео: {message}',
      'library.frames': '{frames} кадров',
      'library.seconds': '{seconds} с',
      'common.error': 'Что-то пошло не так: {message}',
      'common.retry': 'Повторить',
      'common.unknownError': 'Неизвестная ошибка',
      'common.hostOutdated': 'Хостовая часть плагина устарела ({host}, страница — {client}): часть функций не сработает. Откройте Plugins, выключите и снова включите Wan video — или перезапустите харнесс.',
      'common.loading': 'Загрузка…',
      'common.close': 'Закрыть',
    }

    // --------------------------------------------------------------- css ----

    const CSS = `
.wv-page{display:flex;flex-direction:column;align-items:center;box-sizing:border-box;height:100%;min-width:0;min-height:0;padding:0 clamp(24px,4vw,48px);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.6}
.wv-page>*{flex:none;width:100%;max-width:960px}
.wv-body{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;gap:24px;padding:0 0 48px;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable;--dsh-scrollbar-width:9px}
.wv-heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;width:100%;max-width:960px;padding-top:28px;margin-bottom:4px}
.wv-heading h1{flex:0 1 auto;min-width:0;margin:0;font-size:20px;line-height:28px;font-weight:500}
.wv-subtitle{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.wv-headingActions{display:flex;flex:none;align-items:center;gap:8px;white-space:nowrap}
.wv-card{display:flex;flex-direction:column;gap:12px;box-sizing:border-box;padding:20px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-1)}
.wv-cardHead{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}
.wv-cardTitle{margin:0;font-size:14px;line-height:22px;font-weight:500}
.wv-cardHint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.wv-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.wv-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wv-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.wv-input,.wv-select,.wv-textarea{box-sizing:border-box;width:100%;padding:0 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.wv-input,.wv-select{height:34px}
.wv-textarea{padding:8px 12px;min-height:96px;resize:vertical}
.wv-input:focus-visible,.wv-select:focus-visible,.wv-textarea:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.wv-input::placeholder,.wv-textarea::placeholder{color:var(--dsw-alias-label-secondary)}
.wv-input:disabled,.wv-select:disabled,.wv-textarea:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.wv-textarea{font-size:14px}
@media(pointer:coarse){.wv-input,.wv-select,.wv-textarea{font-size:16px}}
.wv-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:none;border-radius:var(--dsw-radius-md);cursor:pointer;font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;padding:0 14px;height:36px}
.wv-btn.sm{height:28px;font-size:12px;line-height:18px;padding:0 10px;border-radius:var(--dsw-radius-sm)}
.wv-btn:disabled{cursor:not-allowed;opacity:.4}
.wv-btn.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
@media(hover:hover){.wv-btn.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}.wv-btn.ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.wv-btn.ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.wv-btn.danger{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
@media(hover:hover){.wv-btn.ghost.wv-libDelete:hover:not(:disabled){color:var(--dsw-alias-state-error-primary)}}
.wv-btn.outline{box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-border-l3)}
@media(hover:hover){.wv-btn.outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.wv-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.wv-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.wv-rowRight{margin-left:auto}
.wv-error{margin:0;padding:8px 12px;border-radius:var(--dsw-radius-md);font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);background:transparent;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);box-shadow:inset 2px 0 0 var(--dsw-alias-state-error-primary)}
.wv-errorText{margin:0;word-break:break-word}
.wv-error .wv-details{margin-top:4px;border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,transparent)}
.wv-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-primary))}
.wv-notice{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary)}
.wv-pill{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px;border:none;border-radius:999px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.wv-pill.inProgress{color:var(--dsw-alias-state-business-primary)}
.wv-pill.done{color:var(--dsw-alias-state-success-primary)}
.wv-pill.failed{color:var(--dsw-alias-state-error-primary)}
.wv-modelMeta{display:flex;flex-wrap:wrap;gap:6px 16px;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wv-modelMeta b{font-weight:500;color:var(--dsw-alias-label-secondary)}
.wv-progressTrack{position:relative;flex:1;min-width:120px;height:6px;border-radius:3px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}
.wv-progressFill{position:absolute;inset:0 auto 0 0;width:0;border-radius:3px;background:var(--dsw-alias-brand-primary);transition:width .5s ease}
.wv-video{display:block;width:100%;max-height:420px;border-radius:var(--dsw-radius-lg);background:#000}
.wv-thumb{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:var(--dsw-radius-md);background:#000}
.wv-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;min-height:96px;padding:12px;border:.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-align:center}
.wv-drop.over{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-secondary)}
.wv-refPreview{display:flex;align-items:flex-start;gap:12px}
.wv-refPreview img{flex:none;width:96px;height:96px;object-fit:cover;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l3)}
.wv-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.wv-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.wv-switch:disabled{cursor:default;opacity:.5}
.wv-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.wv-switchThumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.wv-switch[aria-checked=true] .wv-switchThumb{transform:translate(16px)}
.wv-checkRow{display:flex;align-items:center;gap:10px;min-height:34px}
.wv-checkRow .wv-label{font-size:13px;color:var(--dsw-alias-label-primary)}
.wv-details{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);padding:0 12px}
.wv-details summary{display:flex;align-items:center;gap:6px;min-height:34px;list-style:none;cursor:pointer;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.wv-details summary::-webkit-details-marker{display:none}
.wv-details[open] summary{margin-bottom:8px}
.wv-libList{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;list-style:none;margin:0;padding:0}
.wv-libCard{display:flex;flex-direction:column;gap:8px;min-width:0}
.wv-libVideo{display:block;width:100%;aspect-ratio:16/9;border-radius:var(--dsw-radius-md);background:#000}
.wv-libMeta{display:flex;flex-wrap:wrap;gap:4px 12px;margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.wv-libPrompt{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.wv-elapsed{flex:none;font-variant-numeric:tabular-nums;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wv-path{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.wv-code{box-sizing:border-box;width:100%;min-height:64px;padding:8px 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);resize:vertical}
.wv-code:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}
`

    // -------------------------------------------------------------- utils ----

    /** The client context, set when the plugin applies. */
    let clientCtx = null

    async function api(path, init) {
      const response = await fetch(`api/wan-video/${path}`, {
        ...init,
        headers: { 'content-type': 'application/json' },
      })
      let data = {}
      try {
        data = await response.json()
      } catch {
        data = {}
      }
      if (!response.ok) {
        const message = typeof data?.error?.message === 'string' && data.error.message.trim() !== ''
          ? data.error.message
          : `HTTP ${response.status}`
        throw new Error(message)
      }
      return data
    }

    function fileUrl(name, download) {
      return `api/wan-video/file?name=${encodeURIComponent(name)}${download === true ? '&download=1' : ''}`
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes)) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    }

    function formatWhen(iso) {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleString()
    }

    // ------------------------------------------------------------- pieces ----

    /** Sidebar glyph: an outline clapperboard over a film strip. */
    function PanelIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 24
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size,
        'aria-hidden': true, style: { display: 'block' },
      },
        h('path', {
          d: 'M3.5 9h17', stroke: 'currentColor', 'stroke-width': '1.5', fill: 'none',
          'stroke-linecap': 'round',
        }),
        h('path', {
          d: 'M4.7 9 3.6 6.2a1 1 0 0 1 .6-1.3l13.6-4.3a1 1 0 0 1 1.2.6L20.3 5 5.9 9.4a1 1 0 0 1-1.2-.4Z',
          stroke: 'currentColor', 'stroke-width': '1.5', fill: 'none', 'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M7.2 7.6 9 3.9M11.2 6.4l1.8-3.7M15.2 5.2l1.6-3.3',
          stroke: 'currentColor', 'stroke-width': '1.3', fill: 'none', 'stroke-linecap': 'round',
        }),
        h('rect', {
          x: '3.5', y: '9', width: '17', height: '11.5', rx: '2',
          stroke: 'currentColor', 'stroke-width': '1.5', fill: 'none',
        }),
        h('path', {
          d: 'M14.5 14.9 10.6 12.7v4.4Z', stroke: 'currentColor', 'stroke-width': '1.4',
          fill: 'none', 'stroke-linejoin': 'round',
        }))
    }

    function Field(props) {
      return h('label', { className: 'wv-field' },
        h('span', { className: 'wv-label' }, props.label),
        props.children,
        props.hint === undefined ? null : h('span', { className: 'wv-hint' }, props.hint))
    }

    function Switch(props) {
      return h('button', {
        type: 'button', role: 'switch', className: 'wv-switch',
        'aria-checked': props.checked === true ? 'true' : 'false',
        'aria-label': props.label,
        disabled: props.disabled === true,
        onClick: () => { props.onChange(!(props.checked === true)) },
      }, h('span', { className: 'wv-switchThumb' }))
    }

    // --------------------------------------------------------- reference ----

    /** Below this many bytes per pixel a lossy source is treated as heavily compressed. */
    const LOW_QUALITY_BYTES_PER_PIXEL = 0.15

    function loadImage(src) {
      return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('cannot decode the reference image'))
        image.src = src
      })
    }

    /** Byte size of a data URI's payload. */
    function dataUriBytes(value) {
      const comma = value.indexOf(',')
      return comma < 0 ? 0 : Math.floor((value.length - comma - 1) * 3 / 4)
    }

    /** Dimensions and a quality verdict for one reference, relative to the requested video size. */
    async function inspectReference(value, size) {
      if (!value.startsWith('data:image/')) return null
      const image = await loadImage(value)
      const width = image.naturalWidth, height = image.naturalHeight
      const bytes = dataUriBytes(value)
      const lossless = /^data:image\/png/i.test(value)
      const [targetWidth, targetHeight] = size.split('x').map(Number)
      const compressed = !lossless && bytes / (width * height) < LOW_QUALITY_BYTES_PER_PIXEL
      const small = Math.max(width, height) < 0.75 * Math.max(targetWidth, targetHeight)
      return { width, height, bytes, lowQuality: compressed || small }
    }

    /**
     * Re-encode an uploaded reference for the requested video size: fit inside
     * the frame keeping its aspect ratio, high-quality resampling, and a
     * high-quality format (PNG for lossless sources, JPEG q=0.95 otherwise), so
     * the model never receives a tiny or heavily compressed first frame.
     */
    async function prepareReference(value, size) {
      if (!value.startsWith('data:image/')) return value
      const image = await loadImage(value)
      const [targetWidth, targetHeight] = size.split('x').map(Number)
      const scale = Math.min(targetWidth / image.naturalWidth, targetHeight / image.naturalHeight)
      const width = Math.max(16, Math.round(image.naturalWidth * scale))
      const height = Math.max(16, Math.round(image.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      const png = /^data:image\/png/i.test(value)
      if (!png) {
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, width, height)
      }
      context.drawImage(image, 0, 0, width, height)
      return png ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.95)
    }

    // ------------------------------------------------------------- draft ----

    /** localStorage key holding the generate form between visits. */
    const DRAFT_KEY = 'wan-video:draft'
    /** Data-URI references above this size are not kept in the draft. */
    const REFERENCE_DRAFT_LIMIT = 1_500_000

    function readDraft() {
      try {
        const raw = window.localStorage.getItem(DRAFT_KEY)
        if (raw === null) return {}
        const data = JSON.parse(raw)
        return typeof data === 'object' && data !== null ? data : {}
      } catch {
        return {}
      }
    }

    function storedReference(draft) {
      const reference = draft.reference
      if (typeof reference?.value !== 'string' || reference.value.length > REFERENCE_DRAFT_LIMIT) return null
      return { value: reference.value, name: typeof reference.name === 'string' ? reference.name : '' }
    }

    // --------------------------------------------------------------- page ----

    const DURATIONS = [
      { seconds: 4, frames: 97 },
      { seconds: 5, frames: 121 },
    ]
    const SIZES = ['832x480', '1280x720']
    const X264_PRESETS = ['fast', 'ultrafast', 'superfast', 'veryfast', 'faster', 'medium', 'slow', 'slower', 'veryslow', 'placebo']
    const OUTPUT_QUALITIES = ['default', 'maximum', 'high', 'medium', 'low']

    function WanVideoPage(props) {
      const t = typeof props.t === 'function' ? props.t : (key => key)
      // Read the stored draft at every mount, so returning to the panel restores
      // the latest values rather than the ones from the bundle's first load.
      const [initialDraft] = useState(() => readDraft())

      // ---- host state ----
      const [state, setState] = useState(null)
      const [stateError, setStateError] = useState(null)
      const [library, setLibrary] = useState(null)
      const [deleteArmed, setDeleteArmed] = useState(null)
      const [deleting, setDeleting] = useState(null)
      const [libraryError, setLibraryError] = useState(null)

      // ---- model catalog ----
      const [modelGroups, setModelGroups] = useState(null)
      const modelOptions = useMemo(() => {
        if (modelGroups === null) return []
        const options = []
        for (const group of modelGroups) {
          for (const model of group.models ?? []) {
            options.push({ provider: group.id, providerName: group.name ?? group.id, model: model.id, name: model.name ?? model.id })
          }
        }
        return options
      }, [modelGroups])

      // ---- form state ----
      const [prompt, setPrompt] = useState(typeof initialDraft.prompt === 'string' ? initialDraft.prompt : '')
      const [negativePrompt, setNegativePrompt] = useState(typeof initialDraft.negativePrompt === 'string' ? initialDraft.negativePrompt : '')
      // Improved (English) versions; when non-empty they are sent instead of the drafts.
      const [improvedPrompt, setImprovedPrompt] = useState(typeof initialDraft.improvedPrompt === 'string' ? initialDraft.improvedPrompt : '')
      const [improvedNegative, setImprovedNegative] = useState(typeof initialDraft.improvedNegative === 'string' ? initialDraft.improvedNegative : '')
      const [seedText, setSeedText] = useState(typeof initialDraft.seedText === 'string' ? initialDraft.seedText : '')
      const [reference, setReference] = useState(storedReference(initialDraft))
      const [referenceUrlDraft, setReferenceUrlDraft] = useState(typeof initialDraft.referenceUrlDraft === 'string' ? initialDraft.referenceUrlDraft : '')
      const [sizeMode, setSizeMode] = useState(typeof initialDraft.sizeMode === 'string' ? initialDraft.sizeMode : '832x480')
      const [customWidth, setCustomWidth] = useState(typeof initialDraft.customWidth === 'string' ? initialDraft.customWidth : '832')
      const [customHeight, setCustomHeight] = useState(typeof initialDraft.customHeight === 'string' ? initialDraft.customHeight : '480')
      const [durationFrames, setDurationFrames] = useState(Number.isInteger(initialDraft.durationFrames) ? initialDraft.durationFrames : 97)
      const [customFrames, setCustomFrames] = useState(typeof initialDraft.customFrames === 'string' ? initialDraft.customFrames : '97')
      const [stepsMode, setStepsMode] = useState(initialDraft.stepsMode === 0 ? 0 : 4)
      const [customSteps, setCustomSteps] = useState(typeof initialDraft.customSteps === 'string' ? initialDraft.customSteps : '4')
      const [x264Preset, setX264Preset] = useState(typeof initialDraft.x264Preset === 'string' ? initialDraft.x264Preset : 'fast')
      const [outputQuality, setOutputQuality] = useState(typeof initialDraft.outputQuality === 'string' ? initialDraft.outputQuality : 'default')
      const [upscale, setUpscale] = useState(initialDraft.upscale === true)
      const [upscaleScale, setUpscaleScale] = useState(Number.isInteger(initialDraft.upscaleScale) ? initialDraft.upscaleScale : 2)
      const [extraText, setExtraText] = useState(typeof initialDraft.extraText === 'string' ? initialDraft.extraText : '')
      const [advancedOpen, setAdvancedOpen] = useState(initialDraft.advancedOpen === true)
      const [improveChoice, setImproveChoice] = useState('')

      // ---- job state ----
      const [job, setJob] = useState(null)
      const [jobStartedAt, setJobStartedAt] = useState(null)
      const [jobNotice, setJobNotice] = useState(null)
      const [jobError, setJobError] = useState(null)
      const [jobHint, setJobHint] = useState(null)
      const [elapsed, setElapsed] = useState(null)

      // ---- busy flags ----
      const [generating, setGenerating] = useState(false)
      const [improving, setImproving] = useState(false)
      const [improvingNegative, setImprovingNegative] = useState(false)
      const [resetArmed, setResetArmed] = useState(false)
      const [referenceInfo, setReferenceInfo] = useState(null)
      const [formError, setFormError] = useState(null)
      const [formNotice, setFormNotice] = useState(null)
      const [settingsOpen, setSettingsOpen] = useState(false)

      // ---- settings draft ----
      const [draft, setDraft] = useState(null)
      const [keyDraft, setKeyDraft] = useState('')
      const [savingSettings, setSavingSettings] = useState(false)

      const fileInputRef = useRef(null)

      const applyState = useCallback((next) => {
        setState(next)
        setDraft(current => current === null || next === null
          ? {
            baseUrl: next?.settings?.baseUrl ?? '',
            model: next?.settings?.model ?? '',
            saveDir: next?.settings?.saveDir ?? '',
          }
          : current)
        if ((next?.key?.configured ?? false) === false) setSettingsOpen(true)
        const provider = next?.settings?.improveProvider ?? ''
        const model = next?.settings?.improveModel ?? ''
        setImproveChoice(current => current === '' && provider !== '' && model !== '' ? `${provider} ${model}` : current)
      }, [])

      const refreshState = useCallback(async () => {
        try {
          applyState(await api('state'))
          setStateError(null)
        } catch (error) {
          setStateError(error instanceof Error ? error.message : String(error))
        }
      }, [applyState])

      const refreshLibrary = useCallback(async () => {
        try {
          const data = await api('library')
          setLibrary(data.entries ?? [])
        } catch {
          setLibrary([])
        }
      }, [])

      // Initial load: settings, models, library, and a job restored from storage.
      useEffect(() => {
        void refreshState()
        void refreshLibrary()
        const result = clientCtx !== null ? clientCtx.remote.session.modelCatalog() : undefined
        if (result !== undefined) {
          void result.then(response => {
            if (response.ok) setModelGroups(response.value.groups ?? [])
          }).catch(() => { /* the select simply stays empty */ })
        }
        try {
          const stored = window.localStorage.getItem(JOB_STORAGE_KEY)
          if (stored !== null && stored !== '') {
            setJob({ id: stored, status: 'in_progress', progress: 0 })
            setJobStartedAt(Date.now())
            setJobNotice(t('job.resumed'))
          }
        } catch { /* storage may be unavailable */ }
      }, [refreshState, refreshLibrary]) // eslint-disable-line react-hooks/exhaustive-deps

      // Improve-model default: the session default once the catalog arrives.
      useEffect(() => {
        if (modelGroups === null || improveChoice !== '' || state === null) return
        const provider = state.settings?.improveProvider ?? ''
        const model = state.settings?.improveModel ?? ''
        if (provider !== '' && model !== '') { setImproveChoice(`${provider} ${model}`); return }
        void clientCtx?.remote.session.modelCatalog().then(response => {
          if (!response.ok) return
          const fallback = response.value.default
          if (fallback !== undefined) setImproveChoice(`${fallback.provider} ${fallback.model}`)
        }).catch(() => undefined)
      }, [modelGroups, state, improveChoice]) // eslint-disable-line react-hooks/exhaustive-deps

      // Elapsed-time ticker while a job runs.
      useEffect(() => {
        if (jobStartedAt === null || (job?.status !== 'queued' && job?.status !== 'in_progress')) return
        const tick = () => setElapsed(Math.round((Date.now() - jobStartedAt) / 1000))
        tick()
        const timer = setInterval(tick, 1000)
        return () => clearInterval(timer)
      }, [jobStartedAt, job?.status])

      const activeJobId = job !== null && (job.status === 'queued' || job.status === 'in_progress') ? job.id : null

      const ingestJobData = useCallback((data) => {
        const next = data.job ?? { status: 'unknown' }
        setJob(current => ({
          ...next,
          saved: data.saved ?? current?.saved,
          saveError: next.status === 'completed' ? (data.saveError ?? undefined) : undefined,
        }))
        if (next.status === 'completed' && data.saved !== undefined && data.saved !== null) {
          try { window.localStorage.removeItem(JOB_STORAGE_KEY) } catch { /* best effort */ }
          void refreshLibrary()
        }
        if (next.status === 'failed') {
          try { window.localStorage.removeItem(JOB_STORAGE_KEY) } catch { /* best effort */ }
          // Verbatim server text: never rewritten, so the exact wording reaches the user.
          const raw = typeof next.error?.message === 'string' ? next.error.message : ''
          setJobError(raw !== '' ? raw : t('common.unknownError'))
          // The scheduler reports a crash with an empty cause; note where the fault is.
          setJobHint(/Error executing request [\w-]+:\s*$/.test(raw) ? t('job.serverFault') : null)
        }
        if (next.status === 'unknown') {
          try { window.localStorage.removeItem(JOB_STORAGE_KEY) } catch { /* best effort */ }
          setJobError(t('job.gone'))
        }
      }, [refreshLibrary]) // eslint-disable-line react-hooks/exhaustive-deps

      // Poll the active job.
      useEffect(() => {
        if (activeJobId === null) return
        let cancelled = false
        const poll = async () => {
          try {
            const data = await api(`job?id=${encodeURIComponent(activeJobId)}`)
            if (!cancelled) ingestJobData(data)
          } catch (error) {
            if (!cancelled) setJobError((error instanceof Error ? error.message : String(error)) || t('common.unknownError'))
          }
        }
        void poll()
        const timer = setInterval(poll, 4000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [activeJobId]) // eslint-disable-line react-hooks/exhaustive-deps

      // ---- actions ----

      // Measure the attached reference against the requested size.
      useEffect(() => {
        let cancelled = false
        if (reference === null) { setReferenceInfo(null); return }
        void inspectReference(reference.value, effectiveSize())
          .then(info => { if (!cancelled) setReferenceInfo(info) })
          .catch(() => { if (!cancelled) setReferenceInfo(null) })
        return () => { cancelled = true }
      }, [reference, sizeMode, customWidth, customHeight]) // eslint-disable-line react-hooks/exhaustive-deps

      // Persist the form between panel switches, page reloads, and browser restarts.
      useEffect(() => {
        const payload = {
          prompt, negativePrompt, improvedPrompt, improvedNegative, seedText,
          ...(reference !== null && reference.value.length <= REFERENCE_DRAFT_LIMIT ? { reference } : {}),
          referenceUrlDraft, sizeMode, customWidth, customHeight,
          durationFrames, customFrames, stepsMode, customSteps,
          x264Preset, outputQuality, upscale, upscaleScale, extraText, advancedOpen,
        }
        try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify(payload)) } catch { /* over quota: skip */ }
      }, [prompt, negativePrompt, improvedPrompt, improvedNegative, seedText, reference, referenceUrlDraft, sizeMode, customWidth, customHeight, durationFrames, customFrames, stepsMode, customSteps, x264Preset, outputQuality, upscale, upscaleScale, extraText, advancedOpen]) // eslint-disable-line react-hooks/exhaustive-deps

      /** Remove one video from the library; the first click only arms the card. */
      const onDeleteEntry = async (file) => {
        if (deleting !== null) return
        if (deleteArmed !== file) {
          setDeleteArmed(file)
          setTimeout(() => { setDeleteArmed(current => (current === file ? null : current)) }, 3000)
          return
        }
        setDeleteArmed(null)
        setDeleting(file)
        setLibraryError(null)
        try {
          const data = await api('library/delete', { method: 'POST', body: JSON.stringify({ file }) })
          setLibrary(data.entries ?? [])
          setJob(current => (current?.saved?.file === file ? { ...current, saved: undefined } : current))
        } catch (error) {
          setLibraryError(t('library.deleteError', { message: (error instanceof Error ? error.message : String(error)) || t('common.unknownError') }))
        } finally {
          setDeleting(null)
        }
      }

      /** Clear every field and the stored draft; the first click only arms. */
      const onReset = () => {
        if (resetArmed !== true) {
          setResetArmed(true)
          setTimeout(() => { setResetArmed(false) }, 3000)
          return
        }
        setResetArmed(false)
        setPrompt(''); setNegativePrompt(''); setImprovedPrompt(''); setImprovedNegative(''); setSeedText('')
        setReference(null); setReferenceUrlDraft('')
        setSizeMode('832x480'); setCustomWidth('832'); setCustomHeight('480')
        setDurationFrames(97); setCustomFrames('97'); setStepsMode(4); setCustomSteps('4')
        setX264Preset('fast'); setOutputQuality('default'); setUpscale(false); setUpscaleScale(2)
        setExtraText(''); setAdvancedOpen(false)
        try { window.localStorage.removeItem(DRAFT_KEY) } catch { /* best effort */ }
        setFormError(null)
        setFormNotice(t('generate.resetDone'))
      }

      const onImprove = async () => {
        if (prompt.trim() === '' || improving) return
        const separator = improveChoice.indexOf(' ')
        if (separator <= 0) { setFormError(t('generate.improveError', { message: t('generate.improveModelHint') })); return }
        const provider = improveChoice.slice(0, separator)
        const model = improveChoice.slice(separator + 1)
        if (provider === '' || model === '') { setFormError(t('generate.improveError', { message: t('generate.improveModelHint') })); return }
        setImproving(true)
        setFormError(null)
        try {
          const data = await api('improve', {
            method: 'POST',
            body: JSON.stringify({ prompt, provider, model }),
          })
          if (typeof data.text === 'string' && data.text !== '') setImprovedPrompt(data.text)
          // Remember the chosen route for the next visit.
          void api('settings', { method: 'POST', body: JSON.stringify({ improveProvider: provider, improveModel: model }) }).catch(() => undefined)
        } catch (error) {
          setFormError(t('generate.improveError', { message: (error instanceof Error ? error.message : String(error)) || t('common.unknownError') }))
        } finally {
          setImproving(false)
        }
      }

      const onImproveNegative = async () => {
        if (negativePrompt.trim() === '' || improvingNegative) return
        const separator = improveChoice.indexOf(' ')
        if (separator <= 0) { setFormError(t('generate.improveError', { message: t('generate.improveModelHint') })); return }
        const provider = improveChoice.slice(0, separator)
        const model = improveChoice.slice(separator + 1)
        setImprovingNegative(true)
        setFormError(null)
        try {
          const data = await api('improve', {
            method: 'POST',
            body: JSON.stringify({ prompt: negativePrompt, provider, model, kind: 'negative' }),
          })
          if (typeof data.text === 'string' && data.text !== '') setImprovedNegative(data.text)
        } catch (error) {
          setFormError(t('generate.improveError', { message: error instanceof Error ? error.message : String(error) }))
        } finally {
          setImprovingNegative(false)
        }
      }

      const readReferenceFile = (file) => {
        if (file === undefined || file === null || !file.type.startsWith('image/')) {
          setFormError(t('generate.referenceBadFile'))
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          setReference({ value: String(reader.result), name: file.name })
          setFormError(null)
        }
        reader.readAsDataURL(file)
      }

      const effectiveSize = () => {
        if (sizeMode === 'custom') {
          const width = Math.max(32, Math.min(1920, Math.round(Number(customWidth) || 832)))
          const height = Math.max(32, Math.min(1920, Math.round(Number(customHeight) || 480)))
          return `${width}x${height}`
        }
        return sizeMode
      }

      const effectiveFrames = () => {
        if (durationFrames === 0) {
          const frames = Math.round(Number(customFrames) || 81)
          return frames - ((frames - 1) % 4 === 0 ? 0 : (frames - 1) % 4) // snap down to 4n+1
        }
        return durationFrames
      }

      const effectiveSteps = () => (stepsMode === 0 ? Math.max(1, Math.round(Number(customSteps) || 4)) : stepsMode)

      const parseExtra = () => {
        const text = extraText.trim()
        if (text === '') return undefined
        try {
          return JSON.parse(text)
        } catch (error) {
          throw new Error(`extra JSON: ${error instanceof Error ? error.message : String(error)}`)
        }
      }

      const onGenerate = async () => {
        if (prompt.trim() === '' && improvedPrompt.trim() === '') return
        if (reference === null) {
          setFormError(t('generate.referenceRequired'))
          return
        }
        let extra
        try {
          extra = parseExtra()
        } catch (error) {
          setFormError(error instanceof Error ? error.message : String(error))
          return
        }
        setGenerating(true)
        setFormError(null)
        setFormNotice(null)
        setJobError(null)
        setJobHint(null)
        setJobNotice(null)
        try {
          const seed = seedText.trim() === '' ? undefined : Number(seedText.trim())
          const effectivePrompt = improvedPrompt.trim() !== '' ? improvedPrompt.trim() : prompt.trim()
          const effectiveNegative = improvedNegative.trim() !== '' ? improvedNegative.trim() : negativePrompt.trim()
          const body = {
            prompt: effectivePrompt,
            size: effectiveSize(),
            numFrames: effectiveFrames(),
            steps: effectiveSteps(),
            ...(effectiveNegative === '' ? {} : { negativePrompt: effectiveNegative }),
            ...(seed === undefined ? {} : { seed }),
            ...(reference !== null ? { referenceUrl: await prepareReference(reference.value, effectiveSize()) } : {}),
            ...(referenceUrlDraft.trim() !== '' && reference === null ? { referenceUrl: referenceUrlDraft.trim() } : {}),
            x264Preset,
            outputQuality,
            ...(upscale ? { enableUpscaling: true, upscalingScale } : {}),
            ...(extra === undefined ? {} : { extra }),
          }
          const data = await api('generate', { method: 'POST', body: JSON.stringify(body) })
          setJob({ ...data.job })
          setJobStartedAt(Date.now())
          try { window.localStorage.setItem(JOB_STORAGE_KEY, data.job.id) } catch { /* best effort */ }
        } catch (error) {
          const message = (error instanceof Error ? error.message : String(error)) || t('common.unknownError')
          // An I2V-only endpoint refuses image-less requests; say so in the panel's words.
          const friendly = /requires an ['\u2019]?image_path['\u2019]?\s*input/i.test(message)
            ? t('generate.referenceRequired')
            : message
          setFormError(t('generate.error', { message: friendly }))
        } finally {
          setGenerating(false)
        }
      }

      const onCancelJob = async () => {
        if (job?.id === undefined) return
        try {
          await api('job/delete', { method: 'POST', body: JSON.stringify({ id: job.id }) })
          try { window.localStorage.removeItem(JOB_STORAGE_KEY) } catch { /* best effort */ }
          setJob(null)
          setJobNotice(t('job.cancelled'))
        } catch (error) {
          setJobError(error instanceof Error ? error.message : String(error))
        }
      }

      const onSaveSettings = async () => {
        if (draft === null || savingSettings) return
        setSavingSettings(true)
        setFormError(null)
        try {
          const data = await api('settings', {
            method: 'POST',
            body: JSON.stringify({
              baseUrl: draft.baseUrl,
              model: draft.model,
              saveDir: draft.saveDir,
            }),
          })
          applyState(data.state)
          setFormNotice(data.persisted === true ? t('settings.saved') : t('settings.notPersisted'))
          void refreshLibrary()
        } catch (error) {
          setFormError(error instanceof Error ? error.message : String(error))
        } finally {
          setSavingSettings(false)
        }
      }

      const onSaveKey = async () => {
        if (savingSettings) return
        setSavingSettings(true)
        setFormError(null)
        try {
          await api('key', { method: 'POST', body: JSON.stringify({ value: keyDraft }) })
          setKeyDraft('')
          setFormNotice(t('settings.keyUpdated'))
          await refreshState()
        } catch (error) {
          setFormError(error instanceof Error ? error.message : String(error))
        } finally {
          setSavingSettings(false)
        }
      }

      const onRemoveKey = async () => {
        if (savingSettings) return
        setSavingSettings(true)
        try {
          await api('key', { method: 'POST', body: JSON.stringify({ value: null }) })
          setKeyDraft('')
          await refreshState()
        } catch (error) {
          setFormError(error instanceof Error ? error.message : String(error))
        } finally {
          setSavingSettings(false)
        }
      }

      // ---- render ----

      const settings = state?.settings
      const keyInfo = state?.key
      const modelInfo = state?.modelInfo
      const frames = effectiveFrames()
      const jobStatus = job?.status
      const jobVideo = job?.saved

      return h('div', { className: 'wv-page' },
        h('style', null, CSS),
        h('header', { className: 'wv-heading' },
          h('div', null,
            h('h1', null, t('title')),
            h('p', { className: 'wv-subtitle' }, t('subtitle'))),
          h('div', { className: 'wv-headingActions' },
            modelInfo !== null && modelInfo !== undefined
              ? h('span', { className: 'wv-pill', title: modelInfo.id }, (modelInfo.supportedTaskTypes ?? []).join(' · ') || modelInfo.id)
              : null,
            h('button', {
              type: 'button', className: 'wv-btn sm ghost',
              onClick: () => { setSettingsOpen(current => !current); if (state === null) void refreshState() },
            }, settingsOpen === true ? t('settings.hide') : t('settings.show')))),
        state !== null && state.version !== CLIENT_VERSION
          ? h('p', { className: 'wv-error', role: 'alert' }, t('common.hostOutdated', {
            host: state.version ?? '≤1.3.0', client: CLIENT_VERSION,
          }))
          : null,
        stateError !== null
          ? h('p', { className: 'wv-error' }, t('common.error', { message: stateError || t('common.unknownError') }))
          : null,
        h('main', { className: 'wv-body' },

          // ------------------------------------------------------ settings --
          settingsOpen === true
            ? h('section', { className: 'wv-card', 'aria-label': t('settings.title') },
              h('div', { className: 'wv-cardHead' },
                h('h2', { className: 'wv-cardTitle' }, t('settings.title')),
                keyInfo?.configured === true
                  ? h('span', { className: 'wv-notice' }, keyInfo.source === undefined ? t('settings.apiKeySet') : t('settings.apiKeySource', { source: keyInfo.source }))
                  : h('span', { className: 'wv-hint' }, t('settings.apiKeyMissing'))),
              h('div', { className: 'wv-grid' },
                h(Field, { label: t('settings.baseUrl'), hint: t('settings.baseUrlHint') },
                  h('input', {
                    className: 'wv-input', type: 'text', spellCheck: false,
                    value: draft?.baseUrl ?? '', onChange: e => setDraft({ ...draft, baseUrl: e.target.value }),
                  })),
                h(Field, { label: t('settings.model'), hint: modelInfo?.id ?? t('settings.modelHint') },
                  h('input', {
                    className: 'wv-input', type: 'text', spellCheck: false,
                    placeholder: modelInfo?.id ?? '',
                    value: draft?.model ?? '', onChange: e => setDraft({ ...draft, model: e.target.value }),
                  })),
                h(Field, { label: t('settings.saveDir'), hint: settings?.saveDir ?? t('settings.saveDirHint') },
                  h('input', {
                    className: 'wv-input', type: 'text', spellCheck: false,
                    value: draft?.saveDir ?? '', onChange: e => setDraft({ ...draft, saveDir: e.target.value }),
                  }))),
              h('div', { className: 'wv-row' },
                h('button', { type: 'button', className: 'wv-btn sm primary', disabled: savingSettings, onClick: onSaveSettings }, t('settings.save'))),
              h('div', { className: 'wv-grid' },
                h(Field, { label: t('settings.apiKey'), hint: t('settings.apiKeyPlaceholder') },
                  h('div', { className: 'wv-row' },
                    h('input', {
                      className: 'wv-input', type: 'password', autoComplete: 'off', spellCheck: false,
                      placeholder: t('settings.apiKeyPlaceholder'),
                      value: keyDraft, onChange: e => setKeyDraft(e.target.value),
                    }),
                    h('button', { type: 'button', className: 'wv-btn sm outline', disabled: savingSettings || keyDraft.trim() === '', onClick: onSaveKey }, t('settings.apiKeySave')),
                    keyInfo?.configured === true
                      ? h('button', { type: 'button', className: 'wv-btn sm ghost', disabled: savingSettings, onClick: onRemoveKey }, t('settings.apiKeyClear'))
                      : null))))
            : null,

          modelInfo !== null && modelInfo !== undefined
            ? h('p', { className: 'wv-modelMeta' },
              h('span', null, h('b', null, `${t('settings.modelBadge')}: `), modelInfo.id ?? ''),
              modelInfo.supportedTaskTypes?.length > 0 ? h('span', null, h('b', null, `${t('settings.modelTask')}: `), modelInfo.supportedTaskTypes.join(', ')) : null,
              modelInfo.numGpus !== null && modelInfo.numGpus !== undefined ? h('span', null, h('b', null, `${t('settings.modelGpus')}: `), String(modelInfo.numGpus)) : null,
              modelInfo.ditPrecision != null ? h('span', null, h('b', null, `${t('settings.modelPrecision')}: `), `${modelInfo.ditPrecision} / ${modelInfo.vaePrecision ?? '—'}`) : null,
              modelInfo.pipelineName != null ? h('span', null, h('b', null, `${t('settings.modelPipeline')}: `), modelInfo.pipelineName) : null)
            : null,

          // ------------------------------------------------------ generate --
          h('section', { className: 'wv-card', 'aria-label': t('generate.title') },
            h('div', { className: 'wv-cardHead' },
              h('h2', { className: 'wv-cardTitle' }, t('generate.title')),
              h('span', { className: 'wv-cardHint' }, t('generate.queuedHint'))),
            h(Field, { label: t('generate.prompt'), hint: t('generate.promptHint') },
              h('textarea', {
                className: 'wv-textarea', rows: 4,
                placeholder: t('generate.promptPlaceholder'),
                value: prompt, onChange: e => setPrompt(e.target.value),
              })),
            h('div', { className: 'wv-row' },
              h('button', {
                type: 'button', className: 'wv-btn sm outline',
                disabled: improving || prompt.trim() === '',
                onClick: onImprove,
              }, improving === true ? t('generate.improving') : t('generate.improve')),
              h('select', {
                className: 'wv-select', style: { width: 'auto', minWidth: '220px' },
                'aria-label': t('generate.improveModel'),
                title: t('generate.improveModelHint'),
                value: improveChoice,
                onChange: e => setImproveChoice(e.target.value),
              },
                modelOptions.length === 0
                  ? h('option', { value: '' }, t('generate.improveModel'))
                  : modelOptions.map(option => h('option', {
                    key: `${option.provider} ${option.model}`, value: `${option.provider} ${option.model}`,
                  }, `${option.providerName} / ${option.name}`)))),
            h('span', { className: 'wv-hint' }, t('generate.improveEnglishHint')),
            h(Field, { label: t('generate.promptImproved'), hint: t('generate.promptImprovedHint') },
              h('textarea', {
                className: 'wv-textarea', rows: 3,
                placeholder: t('generate.promptImprovedPlaceholder'),
                value: improvedPrompt, onChange: e => setImprovedPrompt(e.target.value),
              })),
            h(Field, { label: t('generate.reference'), hint: t('generate.referenceHint') },
              reference !== null
                ? h('div', { className: 'wv-refPreview' },
                  h('img', { src: reference.value, alt: reference.name }),
                  h('div', { className: 'wv-field' },
                    h('span', { className: 'wv-hint' }, reference.name),
                    referenceInfo !== null
                      ? h('span', { className: 'wv-hint' }, t('generate.referenceInfo', {
                        width: String(referenceInfo.width), height: String(referenceInfo.height), size: formatBytes(referenceInfo.bytes),
                      }))
                      : null,
                    referenceInfo?.lowQuality === true
                      ? h('span', { className: 'wv-warn' }, t('generate.referenceLowQuality'))
                      : null,
                    h('div', { className: 'wv-row' },
                      h('button', { type: 'button', className: 'wv-btn sm ghost', onClick: () => setReference(null) }, t('generate.referenceRemove')))))
                : h('div', {
                  className: 'wv-drop',
                  onDragOver: e => { e.preventDefault(); e.currentTarget.classList.add('over') },
                  onDragLeave: e => { e.currentTarget.classList.remove('over') },
                  onDrop: e => {
                    e.preventDefault()
                    e.currentTarget.classList.remove('over')
                    readReferenceFile(e.dataTransfer?.files?.[0])
                  },
                },
                  h('button', {
                    type: 'button', className: 'wv-btn sm outline',
                    onClick: () => fileInputRef.current?.click(),
                  }, t('generate.referenceUpload')),
                  h('span', null, t('generate.referenceUrl')),
                  h('div', { className: 'wv-row', style: { justifyContent: 'center' } },
                    h('input', {
                      className: 'wv-input', type: 'text', spellCheck: false,
                      placeholder: t('generate.referenceUrlPlaceholder'),
                      value: referenceUrlDraft, onChange: e => setReferenceUrlDraft(e.target.value),
                    }),
                    h('button', {
                      type: 'button', className: 'wv-btn sm outline',
                      disabled: /^https?:\/\/.+/i.test(referenceUrlDraft.trim()) === false,
                      onClick: () => setReference({ value: referenceUrlDraft.trim(), name: referenceUrlDraft.trim() }),
                    }, t('generate.referenceUseUrl')))),
              h('input', {
                ref: fileInputRef, type: 'file', accept: 'image/*', style: { display: 'none' },
                onChange: e => { readReferenceFile(e.target.files?.[0]); e.target.value = '' },
              })),
            h('div', { className: 'wv-grid' },
              h(Field, { label: t('generate.size') },
                h('select', {
                  className: 'wv-select', value: sizeMode, onChange: e => setSizeMode(e.target.value),
                },
                  h('option', { value: SIZES[0] }, t('generate.sizeFast')),
                  h('option', { value: SIZES[1] }, t('generate.sizeQuality')),
                  h('option', { value: 'custom' }, t('generate.sizeCustom'))),
                sizeMode === 'custom'
                  ? h('div', { className: 'wv-row' },
                    h('input', {
                      className: 'wv-input', type: 'number', min: 32, max: 1920, 'aria-label': t('generate.width'),
                      value: customWidth, onChange: e => setCustomWidth(e.target.value),
                    }),
                    h('span', { className: 'wv-hint' }, '×'),
                    h('input', {
                      className: 'wv-input', type: 'number', min: 32, max: 1920, 'aria-label': t('generate.height'),
                      value: customHeight, onChange: e => setCustomHeight(e.target.value),
                    }))
                  : null),
              h(Field, { label: t('generate.duration'), hint: t('generate.framesHint', { frames: String(frames) }) },
                h('select', {
                  className: 'wv-select', value: String(durationFrames), onChange: e => setDurationFrames(Number(e.target.value)),
                },
                  DURATIONS.map(entry => h('option', { key: entry.frames, value: String(entry.frames) }, `${entry.seconds}s · ${entry.frames}`)),
                  h('option', { value: '0' }, t('generate.durationCustom'))),
                durationFrames === 0
                  ? h('input', {
                    className: 'wv-input', type: 'number', min: 9, max: 1001, step: 4,
                    value: customFrames, onChange: e => setCustomFrames(e.target.value),
                  })
                  : null),
              h(Field, { label: t('generate.steps'), hint: stepsMode === 0 && effectiveSteps() !== 4 ? t('generate.stepsWarning') : t('generate.stepsHint') },
                h('select', {
                  className: 'wv-select', value: String(stepsMode), onChange: e => setStepsMode(Number(e.target.value)),
                },
                  h('option', { value: '4' }, t('generate.stepsFast')),
                  h('option', { value: '0' }, t('generate.stepsCustom'))),
                stepsMode === 0
                  ? h('input', {
                    className: 'wv-input', type: 'number', min: 1, max: 50,
                    value: customSteps, onChange: e => setCustomSteps(e.target.value),
                  })
                  : null),
              h(Field, { label: t('generate.seed') },
                h('div', { className: 'wv-row' },
                  h('input', {
                    className: 'wv-input', type: 'number', min: 0, max: 2147483647,
                    placeholder: t('generate.seedPlaceholder'),
                    value: seedText, onChange: e => setSeedText(e.target.value),
                  }),
                  h('button', {
                    type: 'button', className: 'wv-btn sm ghost', title: t('generate.seedRandom'),
                    onClick: () => setSeedText(String(Math.floor(Math.random() * 2147483647))),
                  }, '🎲')))),
            h(Field, { label: t('generate.negative'), hint: t('generate.improveEnglishHint') },
              h('div', { className: 'wv-row' },
                h('input', {
                  className: 'wv-input', type: 'text', spellCheck: false,
                  placeholder: t('generate.negativePlaceholder'),
                  value: negativePrompt, onChange: e => setNegativePrompt(e.target.value),
                }),
                h('button', {
                  type: 'button', className: 'wv-btn sm outline',
                  disabled: improvingNegative || negativePrompt.trim() === '',
                  onClick: onImproveNegative,
                }, improvingNegative === true ? t('generate.improving') : t('generate.improveNegative'))),
              h('input', {
                className: 'wv-input', type: 'text', spellCheck: false,
                placeholder: t('generate.negativeImprovedPlaceholder'),
                value: improvedNegative, onChange: e => setImprovedNegative(e.target.value),
                'aria-label': t('generate.negativeImproved'),
              })),
            h('details', { className: 'wv-details', open: advancedOpen, onToggle: e => setAdvancedOpen(e.target.open) },
              h('summary', null, t('generate.advanced')),
              h('div', { className: 'wv-grid' },
                h(Field, { label: t('generate.x264') },
                  h('select', { className: 'wv-select', value: x264Preset, onChange: e => setX264Preset(e.target.value) },
                    X264_PRESETS.map(preset => h('option', { key: preset, value: preset }, preset)))),
                h(Field, { label: t('generate.outputQuality') },
                  h('select', { className: 'wv-select', value: outputQuality, onChange: e => setOutputQuality(e.target.value) },
                    OUTPUT_QUALITIES.map(quality => h('option', { key: quality, value: quality }, quality)))),
                h(Field, { label: t('generate.upscale') },
                  h('div', { className: 'wv-checkRow' },
                    h(Switch, {
                      checked: upscale, label: t('generate.upscale'), onChange: next => setUpscale(next),
                    }),
                    upscale === true
                      ? h('select', {
                        className: 'wv-select', style: { width: 'auto' }, 'aria-label': t('generate.upscaleScale'),
                        value: String(upscaleScale), onChange: e => setUpscaleScale(Number(e.target.value)),
                      }, [2, 3, 4].map(scale => h('option', { key: scale, value: String(scale) }, `×${scale}`)))
                      : null))),
              h(Field, { label: t('generate.extra'), hint: t('generate.extraHint') },
                h('textarea', {
                  className: 'wv-code', rows: 3, spellCheck: false,
                  placeholder: '{ "lora": { "name": "…" } }',
                  value: extraText, onChange: e => setExtraText(e.target.value),
                }))),
            formError !== null && formError !== '' ? h('p', { className: 'wv-error', role: 'alert' }, formError) : null,
            formNotice !== null ? h('p', { className: 'wv-notice' }, formNotice) : null,
            h('div', { className: 'wv-row' },
              h('button', {
                type: 'button', className: 'wv-btn primary',
                disabled: generating || improving || (prompt.trim() === '' && improvedPrompt.trim() === '') || reference === null,
                onClick: onGenerate,
              }, generating === true ? t('generate.generating') : t('generate.submit')),
              h('button', {
                type: 'button', className: 'wv-btn ghost wv-rowRight',
                disabled: generating || improving || improvingNegative,
                onClick: onReset,
              }, resetArmed === true ? t('generate.resetConfirm') : t('generate.reset'))),

            // ---------------------------------------------------------- job --
            job !== null
              ? h('div', { className: 'wv-card', style: { marginTop: '8px' } },
                h('div', { className: 'wv-row' },
                  h('span', {
                    className: `wv-pill ${jobStatus === 'in_progress' ? 'inProgress' : jobStatus === 'completed' ? 'done' : jobStatus === 'failed' ? 'failed' : ''}`,
                  }, t(`job.status.${jobStatus ?? 'unknown'}`)),
                  jobStatus === 'queued' || jobStatus === 'in_progress'
                    ? h('div', { className: 'wv-row', style: { flex: 1, minWidth: '160px' } },
                      h('div', { className: 'wv-progressTrack', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': job.progress ?? 0 },
                        h('div', { className: 'wv-progressFill', style: { width: `${Math.max(0, Math.min(100, Number(job.progress) || 0))}%` } })),
                      h('span', { className: 'wv-elapsed' }, t('job.progress', { progress: String(Math.max(0, Math.min(100, Number(job.progress) || 0))) })),
                      elapsed !== null ? h('span', { className: 'wv-elapsed' }, t('job.elapsed', { seconds: String(elapsed) })) : null,
                      h('button', { type: 'button', className: 'wv-btn sm ghost wv-rowRight', onClick: onCancelJob }, t('job.cancel')))
                    : null),
                jobNotice !== null ? h('p', { className: 'wv-hint' }, jobNotice) : null,
                jobError !== null && jobError !== ''
                  ? h('div', { className: 'wv-error', role: 'alert' },
                    h('p', { className: 'wv-errorText' }, jobError),
                    jobHint !== null ? h('p', { className: 'wv-hint' }, jobHint) : null,
                    h('details', { className: 'wv-details' },
                      h('summary', null, t('job.rawResponse')),
                      h('textarea', {
                        className: 'wv-code', readOnly: true, rows: 10, spellCheck: false,
                        'aria-label': t('job.rawResponse'),
                        value: JSON.stringify(job ?? {}, null, 2),
                      })))
                  : null,
                job?.status === 'completed' && job?.saveError !== undefined && job?.saveError !== null
                  ? h('p', { className: 'wv-error' }, t('job.saveError', { message: String(job.saveError) }))
                  : null,
                jobVideo !== undefined && jobVideo !== null
                  ? h('div', null,
                    h('video', {
                      className: 'wv-video', controls: true, preload: 'metadata',
                      src: fileUrl(jobVideo.file),
                    }),
                    h('p', { className: 'wv-path' }, t('job.savedTo', { path: `${settings?.saveDir ?? ''}/${jobVideo.file}` })),
                    h('div', { className: 'wv-row' },
                      h('a', { className: 'wv-btn sm outline', href: fileUrl(jobVideo.file, true), download: jobVideo.file }, t('job.download'))))
                  : null)
              : null),

          // ----------------------------------------------------- library --
          h('section', { className: 'wv-card', 'aria-label': t('library.title') },
            h('div', { className: 'wv-cardHead' },
              h('div', null,
                h('h2', { className: 'wv-cardTitle' }, t('library.title')),
                h('p', { className: 'wv-cardHint' }, t('library.subtitle'))),
              h('button', { type: 'button', className: 'wv-btn sm ghost', onClick: () => { void refreshLibrary() } }, t('library.refresh'))),
            libraryError !== null ? h('p', { className: 'wv-error', role: 'alert' }, libraryError) : null,
            library === null
              ? h('p', { className: 'wv-cardHint' }, t('common.loading'))
              : library.length === 0
                ? h('p', { className: 'wv-cardHint' }, t('library.empty'))
                : h('ul', { className: 'wv-libList' },
                  library.map(entry => h('li', { key: entry.file, className: 'wv-libCard' },
                    entry.present === false
                      ? h('div', { className: 'wv-drop' }, t('library.missing'))
                      : h('video', {
                        className: 'wv-libVideo', controls: true, preload: 'metadata',
                        src: fileUrl(entry.file),
                        poster: entry.refFile !== undefined ? fileUrl(entry.refFile) : undefined,
                      }),
                    h('p', { className: 'wv-libPrompt', title: entry.prompt ?? '' }, entry.prompt ?? ''),
                    h('p', { className: 'wv-libMeta' },
                      h('span', null, formatWhen(entry.createdAt)),
                      h('span', null, formatBytes(entry.bytes)),
                      entry.numFrames !== null && entry.numFrames !== undefined ? h('span', null, t('library.frames', { frames: String(entry.numFrames) })) : null,
                      entry.size !== '' && entry.size !== undefined ? h('span', null, entry.size) : null,
                      entry.steps !== null && entry.steps !== undefined ? h('span', null, `${entry.steps} steps`) : null),
                    h('div', { className: 'wv-row' },
                      entry.present === false
                        ? null
                        : h('a', { className: 'wv-btn sm outline', href: fileUrl(entry.file, true), download: entry.file }, t('library.download')),
                      h('button', {
                        type: 'button',
                        className: `wv-btn sm ${deleteArmed === entry.file ? 'danger' : 'ghost'} wv-rowRight`,
                        disabled: deleting !== null,
                        'aria-label': t('library.delete'),
                        onClick: () => { void onDeleteEntry(entry.file) },
                      }, deleting === entry.file
                        ? t('library.deleting')
                        : deleteArmed === entry.file ? t('library.deleteConfirm') : t('library.delete')))))))))
    }

    // -------------------------------------------------------------- apply ----

    return {
      inject: ['slots', 'locale', 'remote', 'remote.session'],
      apply(ctx) {
        clientCtx = ctx
        ctx.effect(() => ctx.locale.register(NS, { en, ru }), 'wan-video: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, WanVideoPage)), 'wan-video: main panel')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 14,
          locale: NS,
          label: () => t('panel'),
        }, PanelIcon)), 'wan-video: sidebar entry')
      },
    }
  },
})
