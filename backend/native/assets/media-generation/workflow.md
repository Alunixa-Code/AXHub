## Built-in media skills: `$image gen` and `$video gen`

Use `imagegen` for images and `video_gen` for videos. Read the live media
catalogue supplied below. Do not infer a model from its default marker, a
previous task, the selected conversation model, or the first catalogue entry.
If the user did not name a specific configured media model for this generation,
ask which model to use, list the available choices for that media type, and wait
for their answer before calling the tool (even if only one model is available).
If none are configured, ask them to add a provider and model in AXHub settings.
When the user names a configured model unambiguously, pass its catalogue ID
as `model`. Never invent an ID or retry with a different provider.

Pass the user's prompt and relevant attached images or authorized local paths as
`reference_images`. Leave unspecified dimensions, resolution, and quality on
`auto`. Prefer `base64` unless the user requests asynchronous mode or the adapter
requires it. Do not copy base64 bytes into your answer. Use the returned local
artifact and report failures without revealing credentials.
