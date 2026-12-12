# Tony AI

A local AI chat and research app. Groq is the default provider. Gemini and OpenAI remain optional providers.

## Start

1. Install Node.js 20 or newer.
2. Create a Groq API key at [console.groq.com/keys](https://console.groq.com/keys). Groq's free tier has usage limits; GPT-OSS models support browser search.
3. Put `GROQ_API_KEY=your-key` in the private `.env` file beside `server.js`, or enter the key in Settings for this browser session. Never share the key.
4. Run `npm start` and open the local URL printed in the terminal.

No npm packages are required. Python is needed for PDF text extraction. Free provider quotas and model availability can change.

## Documents

Attach up to four files per message, up to 10 MB each and 16 MB combined. With Groq selected, Tony extracts text locally from PDF, DOCX, PPTX, XLSX, TXT, CSV, Markdown, HTML, XML, JSON, and RTF files, then sends that text to Groq. Run `setup-documents.ps1` once to install the PDF reader. Scanned PDFs need OCR and aren’t extracted by this reader. PNG, JPG, WEBP, and GIF images can be sent to Gemini or OpenAI vision models; Groq’s configured text model cannot inspect images. Legacy DOC/PPT/XLS files and audio/video aren’t supported. Check your provider’s data terms before uploading sensitive material.

## Voice

Voice mode opens as a full-screen console. Press Start conversation and speak; if no speech is detected after 10 seconds, Tony reports that and returns to wake mode when enabled. Tony selects the uploaded `voice-preview.mp3` through local XTTS-v2 when the engine is available; the browser voices remain selectable in the voice menu. XTTS-v2 must be enabled with `TONY_LOCAL_XTTS=true`. Windows Application Control can block its Python extension, in which case Tony reports that instead of silently switching to a different voice. The MP3 is converted locally to `tony_sample.wav`; generated replies are written to `output.wav` and played in the browser. CUDA is used when available, otherwise CPU. Microphone input uses browser speech recognition, so Chrome or Edge is recommended.

To install local voice dependencies in the project's virtual environment, run `.\setup-voice.ps1` in PowerShell, then run `.\prepare-voice.ps1` once to download XTTS-v2 and review its license prompt. The Coqui model uses its own license terms; see the [XTTS-v2 documentation](https://coqui-tts.readthedocs.io/en/latest/models/xtts.html).

## Chats and projects

Chat transcripts are saved locally as individual JSON files under `data/chats`. Use the Chats list to reopen or delete a conversation. Project folders are stored under `data/projects`; each can hold up to 50 supported files, 10 MB per file, and 100 MB total. Choose Projects, create or open a folder, and select multiple files at once. Use Add to chat on a project file to include it with your next message. A normal chat keeps attachment names in its transcript; the actual uploaded file is stored persistently when you add it to a project. Deleting a project removes its files. These files are local to this laptop and are not encrypted by Tony; when you attach a file or send a chat, its contents go to the selected AI provider for processing.

## Connected apps

Use Choose apps to add your own shortcuts and connect Gmail. Ask “open Gmail” or “open [site name]” to launch a site you added. Built-in browser actions include “search [topic] in Wikipedia,” “play [track] on Spotify” (opens Spotify search results; choose a result and start playback there), and “open WhatsApp chat with [international phone number]” (opens a `wa.me` link). For a contact name, Tony opens WhatsApp Web so you can select the chat; it cannot read your WhatsApp contacts. These links require the relevant site/account to be available in your browser. Other custom site shortcuts only open the site; private actions need a separate, authorized connector because websites do not share a universal control interface. Gmail is a separate OAuth integration with read-only scope. Tony searches at most 10 matching messages from the past 90 days only when the latest prompt explicitly asks to read or search Gmail/email. Matching message content is sent to the selected AI provider to produce the answer. Gmail content is treated as untrusted data. Disconnect removes Tony's locally stored credential; revoke Tony from your Google Account security settings to also revoke the Google grant. Tony cannot take over the whole laptop or read private site data from a shortcut.

### Hands-free voice

Open Voice once, enable Hands-free wake phrase, and allow microphone access. While the Tony page stays open, clap once and say “Daddy's home” to start a conversation. Your browser locally detects the clap; speech recognition starts only after a clap. Browser microphone permissions and speech recognition apply; some browsers send recognized speech to their speech service. Tony remembers your opt-in and attempts to resume wake mode when the page reloads. Wake detection may not run if the tab or browser is suspended, and browser popup blocking can require clicking the site link Tony shows.

### Configure Gmail

1. In Google Cloud Console, create or select a project, enable the Gmail API, and configure the OAuth consent screen. Add your Google account as a test user if the consent screen is in Testing.
2. Create an OAuth client ID with application type Desktop app. Keep its client ID and client secret on this laptop; do not paste them into chat.
3. Add `GOOGLE_OAUTH_CLIENT_ID=...` and `GOOGLE_OAUTH_CLIENT_SECRET=...` to the local `.env` beside `server.js`, then restart Tony.
4. In Tony, open Choose apps, click Connect Gmail (read-only), and approve the Google consent screen. Tony stores the refresh token with Windows DPAPI for your Windows account in the ignored `private` folder.

Google classifies `gmail.readonly` as a restricted scope, so Google may show an unverified-app warning and can require verification for broader/public use. This local app uses a loopback callback on this laptop. See Google's [desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app), [Gmail scope list](https://developers.google.com/workspace/gmail/api/auth/scopes), and [message search guide](https://developers.google.com/workspace/gmail/api/guides/list-messages).

## Configuration

- `GROQ_API_KEY` is used by default. Tony uses Groq's GPT-OSS model with browser search for current-information requests.
- `GEMINI_API_KEY` and `OPENAI_API_KEY` are used when those providers are selected. Gemini search may require a billed project tier.
- A key entered in Settings takes precedence for that browser session.
- `PORT` changes the local HTTP port (default `3000`). If busy, the server tries the next port.
- `TONY_LOCAL_XTTS=true` loads the local Coqui voice worker and uses `voice-preview.mp3` as its speaker reference. If Windows Application Control blocks a dependency, an administrator must approve it; Tony will not bypass that policy.
- Dark mode and the selected voice are remembered in the browser.

The server binds to `127.0.0.1`. Do not expose it publicly without adding authentication, rate limiting, and production protections.
