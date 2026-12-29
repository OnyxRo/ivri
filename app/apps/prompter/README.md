# Teleprompter

A teleprompter for your own remarks, testimony and talking points. The reading view lives in the overlay window, which Windows keeps out of screen capture, so it doesn't show in a screen share or recording.

## Using it

Open Prompter from the capsule. Paste text, open a .txt, .md or .docx file, or pick a saved script. Save keeps it in the list with its title (the first line if you don't give one). Start puts the reading view up near the top center of the screen, closest to a webcam, after a 3 second countdown.

| Key | Does |
| --- | --- |
| Space | Pause and resume (during the countdown, start paused) |
| Up, Down | Faster, slower |
| Right, Left | Next paragraph; back to the start of this one, then the one before |
| Esc | Close |

The mouse wheel scrolls by hand. Drag the top bar to move the view and the corner to resize it. Its place, size and every setting are remembered.

The bar has speed, text size, line width, mirror (for a glass prompter), the reading line, words a minute for the time estimate (150 by default), back to the start, and close. It shows time elapsed and an estimate of time left, from the words still below the reading line.

Keys reach the view while the Ivri overlay has focus. Starting gives it focus. If you click into another app (Zoom, say), click the reading view once to get the keys back.

## Read aloud

- MP3 (in the panel) reads the script into `Documents\Read aloud\<title>.mp3` and shows it in Explorer.
- The speaker button in the reading view plays the script from the paragraph on the reading line, one paragraph at a time, and moves the view along. Click it again to stop.

Both use Piper through the hidden `speech` app (`apps/speech/`). The first use downloads Piper and one English voice (about 85 MB) into `%APPDATA%\ivri\piper`; after that it works offline. MP3 needs ffmpeg on PATH, otherwise you get a WAV.

## Files

- `lib.js`: the parts that need no Electron, shared by the service and the panel. Markdown to plain text, a small .docx reader (word/document.xml out of the zip, paragraphs from `<w:p>`), paragraphs, word counts, reading time, settings limits, where the view goes, paragraph jumps.
- `service.js`: saved scripts (`list`, `get`, `save`, `remove`), `openFile` (file picker), and the reading view settings (`prefs`, `setPrefs`).
- `panel.js`: the panel and the reading view (`window.IvriPrompter`). The view is added to the overlay page as a `.hit` element, so it takes the mouse and stays up when the panel closes.

Tests are in `app/test/prompter.test.js` and `app/test/prompter-follow.test.js`.
