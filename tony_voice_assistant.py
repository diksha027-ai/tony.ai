"""A standalone, local-command Tony-style voice assistant.

Install the Python packages with:
    python -m pip install SpeechRecognition pyttsx3 PyAudio

Tkinter is included with most Windows and macOS Python installers. On Linux,
install the python3-tk system package if Tkinter is missing.

SpeechRecognition's recognize_google() is used for microphone transcription.
It needs an internet connection but no API key. Time, app launching, file reading,
and text-to-speech are handled locally. For offline speech recognition, install
PocketSphinx and replace recognize_google() with recognize_sphinx().
"""

from __future__ import annotations

import os
import platform
import queue
import re
import shutil
import subprocess
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
import tkinter as tk
from tkinter import font as tkfont
from urllib.parse import quote_plus

import pyttsx3
import speech_recognition as sr


# Keep spoken and displayed file contents bounded so a large file cannot stall
# the assistant or produce an excessively long spoken response.
MAX_FILE_BYTES = 1_000_000
MAX_SPOKEN_CHARS = 8_000


class TonyVoiceAssistant:
    """Owns the Tk window, microphone worker, command parser, and TTS engine."""

    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.root.title("TONY | Voice Interface")
        self.root.geometry("760x540")
        self.root.minsize(620, 460)
        self.root.configure(bg="#070d16")

        self.events: queue.Queue[tuple[str, str]] = queue.Queue()
        self.stop_event = threading.Event()
        self.worker: threading.Thread | None = None
        self.listening = False
        self._build_interface()
        self.root.protocol("WM_DELETE_WINDOW", self.close)
        self.root.after(100, self._drain_events)
        self.set_status("STANDBY", "Press START LISTENING, then say ‘Tony’.")

    # Build the dark, minimal console and keep all widget updates on Tk's thread.
    def _build_interface(self) -> None:
        self.title_font = tkfont.Font(family="Segoe UI Light", size=12, weight="normal")
        self.body_font = tkfont.Font(family="Segoe UI Light", size=12, weight="normal")
        self.small_font = tkfont.Font(family="Segoe UI", size=9, weight="normal")

        header = tk.Frame(self.root, bg="#070d16")
        header.pack(fill="x", padx=42, pady=(30, 0))
        tk.Label(header, text="TONY", bg="#070d16", fg="#72ddff",
                 font=("Segoe UI Light", 25, "normal")).pack(anchor="w")
        tk.Label(header, text="PERSONAL VOICE INTERFACE  /  LOCAL COMMAND MODE",
                 bg="#070d16", fg="#71879a", font=self.small_font).pack(anchor="w", pady=(3, 0))

        self.orb = tk.Canvas(self.root, width=180, height=180, bg="#070d16",
                             highlightthickness=0, bd=0)
        self.orb.pack(pady=(14, 10))
        self._draw_orb(False)

        self.status_label = tk.Label(self.root, text="", bg="#070d16", fg="#72ddff",
                                     font=("Segoe UI", 10, "bold"))
        self.status_label.pack(pady=(0, 4))
        self.detail_label = tk.Label(self.root, text="", bg="#070d16", fg="#9db1c2",
                                     font=self.small_font, wraplength=650)
        self.detail_label.pack(pady=(0, 14))

        panels = tk.Frame(self.root, bg="#070d16")
        panels.pack(fill="both", expand=True, padx=42, pady=(0, 12))
        self.command_text = self._make_panel(panels, "LAST COMMAND")
        self.reply_text = self._make_panel(panels, "TONY RESPONSE")

        footer = tk.Frame(self.root, bg="#070d16")
        footer.pack(fill="x", padx=42, pady=(0, 28))
        self.listen_button = tk.Button(
            footer, text="START LISTENING", command=self.start_listening,
            bg="#0a2637", fg="#8de8ff", activebackground="#103b50",
            activeforeground="#d9f8ff", relief="flat", bd=0,
            font=("Segoe UI", 10, "bold"), padx=22, pady=11, cursor="hand2"
        )
        self.listen_button.pack(side="left")
        tk.Label(footer, text="Say ‘Tony’ to wake. Say ‘goodbye’ or ‘stop’ to exit.",
                 bg="#070d16", fg="#71879a", font=self.small_font).pack(side="left", padx=14)

    def _make_panel(self, parent: tk.Widget, heading: str) -> tk.Text:
        frame = tk.Frame(parent, bg="#142337", padx=1, pady=1)
        frame.pack(fill="both", expand=True, pady=5)
        tk.Label(frame, text=heading, anchor="w", bg="#0c1726", fg="#62c9ee",
                 font=("Segoe UI", 8, "bold"), padx=13, pady=8).pack(fill="x")
        widget = tk.Text(frame, height=3, wrap="word", state="disabled",
                         bg="#0a1320", fg="#d0e1ed", insertbackground="#72ddff",
                         relief="flat", bd=0, padx=13, pady=10,
                         font=self.body_font, highlightthickness=0)
        widget.pack(fill="both", expand=True)
        return widget

    def _draw_orb(self, active: bool) -> None:
        """Draw a simple reactor-like set of rings as a Tk canvas graphic."""
        self.orb.delete("all")
        cx = cy = 90
        ring_color = "#2cc9f2" if active else "#1a5873"
        for radius, dash in ((73, ()), (59, (2, 4)), (42, ())):
            self.orb.create_oval(cx-radius, cy-radius, cx+radius, cy+radius,
                                 outline=ring_color, width=1 if radius != 42 else 2,
                                 dash=dash)
        self.orb.create_oval(69, 69, 111, 111, fill="#0b3952", outline="#6be5ff", width=1)
        self.orb.create_text(cx, cy, text="T", fill="#d9f8ff",
                             font=("Segoe UI Light", 20, "normal"))
        self.orb.create_oval(125, 39, 130, 44, fill="#98efff", outline="")

    @staticmethod
    def _set_text(widget: tk.Text, text: str) -> None:
        widget.configure(state="normal")
        widget.delete("1.0", "end")
        widget.insert("1.0", text)
        widget.configure(state="disabled")

    def set_status(self, status: str, detail: str) -> None:
        self.status_label.configure(text=status)
        self.detail_label.configure(text=detail)
        self._draw_orb(status in {"LISTENING", "COMMAND RECEIVED"})

    # Start microphone access on a daemon thread so Tk remains responsive.
    def start_listening(self) -> None:
        if self.listening:
            return
        self.stop_event.clear()
        self.listening = True
        self.listen_button.configure(state="disabled", text="LISTENING…")
        self.set_status("INITIALIZING", "Calibrating the microphone. One moment.")
        self.worker = threading.Thread(target=self._listen_loop, name="TonyMicrophone", daemon=True)
        self.worker.start()

    def _listen_loop(self) -> None:
        recognizer = sr.Recognizer()
        recognizer.dynamic_energy_threshold = True
        recognizer.pause_threshold = 0.7
        try:
            with sr.Microphone() as source:
                recognizer.adjust_for_ambient_noise(source, duration=0.8)
                self.events.put(("status", "Listening for the wake word ‘Tony’."))
                while not self.stop_event.is_set():
                    try:
                        audio = recognizer.listen(source, timeout=1, phrase_time_limit=4)
                    except sr.WaitTimeoutError:
                        continue
                    try:
                        heard = recognizer.recognize_google(audio, language="en-US").strip()
                    except sr.UnknownValueError:
                        continue
                    except sr.RequestError as exc:
                        self.events.put(("error", f"Speech recognition needs an internet connection: {exc}"))
                        time.sleep(2)
                        continue

                    wake = re.search(r"\btony\b", heard, flags=re.IGNORECASE)
                    if not wake:
                        continue

                    remainder = heard[wake.end():].strip(" ,.!?")
                    self.events.put(("status", "Wake word detected. Listening for your command."))
                    if remainder:
                        command = remainder
                    else:
                        # A short gap helps avoid treating the wake word itself as a command.
                        time.sleep(0.25)
                        try:
                            command_audio = recognizer.listen(source, timeout=8, phrase_time_limit=12)
                        except sr.WaitTimeoutError:
                            self._say("I did not hear a command. Standing by.")
                            self.events.put(("status", "Listening for the wake word ‘Tony’."))
                            continue
                        try:
                            command = recognizer.recognize_google(command_audio, language="en-US").strip()
                        except sr.UnknownValueError:
                            self._say("I could not make out that command. Please try again.")
                            self.events.put(("status", "Listening for the wake word ‘Tony’."))
                            continue
                        except sr.RequestError as exc:
                            self.events.put(("error", f"Speech recognition needs an internet connection: {exc}"))
                            continue

                    self.events.put(("command", command))
                    reply, should_stop = self.handle_command(command)
                    self.events.put(("reply", reply))
                    self._say(reply)
                    if should_stop:
                        self.stop_event.set()
                        break
                    self.events.put(("status", "Listening for the wake word ‘Tony’."))
        except (OSError, AttributeError) as exc:
            self.events.put(("error", f"Microphone is unavailable: {exc}"))
        except Exception as exc:  # Surface driver errors in the GUI rather than killing Tk.
            self.events.put(("error", f"Assistant error: {exc}"))
        finally:
            self.events.put(("stopped", "Listener stopped."))

    # Parse supported phrases with simple patterns and perform their local action.
    def handle_command(self, command: str) -> tuple[str, bool]:
        normalized = command.strip().lower().strip(" .,!?")
        if normalized in {"goodbye", "stop", "quit", "exit"}:
            return "Understood. Shutting down the voice interface. Until next time.", True

        match = re.match(r"^(?:search google for|google)\s+(.+)$", command, re.IGNORECASE)
        if match:
            query = match.group(1).strip()
            webbrowser.open("https://www.google.com/search?q=" + quote_plus(query))
            return f"Searching Google for {query}.", False

        match = re.match(r"^read file\s+(.+)$", command, re.IGNORECASE)
        if match:
            return self._read_file(match.group(1).strip()), False

        if normalized in {"tell me the time", "what time is it", "time"}:
            return f"The local time is {datetime.now().strftime('%I:%M %p').lstrip('0')}.", False

        match = re.match(r"^open\s+(.+)$", command, re.IGNORECASE)
        if match:
            return self._open_application(match.group(1).strip()), False

        return "I did not recognize that command. Try search Google for a topic, open Notepad, read file followed by a path, or tell me the time.", False

    def _read_file(self, raw_path: str) -> str:
        path_text = raw_path.strip().strip('"').strip("'")
        try:
            path = Path(path_text).expanduser()
            if not path.is_file():
                return f"I could not find a text file at {path_text}."
            if path.stat().st_size > MAX_FILE_BYTES:
                return f"That file is larger than the one megabyte reading limit: {path.name}."
            content = path.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError:
            return "That file is not UTF-8 text, so I cannot read it aloud safely."
        except OSError as exc:
            return f"I could not read that file: {exc}."

        content = " ".join(content.split())
        if not content:
            return f"{path.name} is empty."
        if len(content) > MAX_SPOKEN_CHARS:
            content = content[:MAX_SPOKEN_CHARS].rsplit(" ", 1)[0] + ". The rest was omitted."
        return f"Reading {path.name}. {content}"

    def _open_application(self, requested: str) -> str:
        """Launch a friendly name or installed executable without invoking a shell."""
        app = requested.strip().strip('"').strip("'")
        key = re.sub(r"\s+", " ", app.lower())
        system = platform.system()
        known: dict[str, dict[str, list[str]]] = {
            "notepad": {
                "Windows": ["notepad.exe"], "Darwin": ["open", "-a", "TextEdit"],
                "Linux": ["gedit"],
            },
            "text editor": {
                "Windows": ["notepad.exe"], "Darwin": ["open", "-a", "TextEdit"],
                "Linux": ["gedit"],
            },
            "textedit": {"Darwin": ["open", "-a", "TextEdit"]},
            "calculator": {
                "Windows": ["calc.exe"], "Darwin": ["open", "-a", "Calculator"],
                "Linux": ["gnome-calculator"],
            },
            "paint": {"Windows": ["mspaint.exe"]},
        }
        argv = known.get(key, {}).get(system)
        if argv is None:
            if not re.fullmatch(r"[\w .+-]{1,80}", app, flags=re.UNICODE):
                return "That application name contains unsupported characters."
            executable = shutil.which(app)
            if executable:
                argv = [executable]
            elif system == "Darwin":
                argv = ["open", "-a", app]
            else:
                return f"I could not find an installed application named {app}."
        try:
            launch_options = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
            if system != "Windows":
                launch_options["start_new_session"] = True
            subprocess.Popen(argv, **launch_options)
            return f"Opening {app}."
        except (OSError, subprocess.SubprocessError) as exc:
            return f"I could not open {app}: {exc}."

    # pyttsx3 runs in the microphone worker, keeping its event loop off Tk's thread.
    def _say(self, text: str) -> None:
        try:
            if not hasattr(self, "speech_engine"):
                self.speech_engine = pyttsx3.init()
                self.speech_engine.setProperty("rate", 172)
                self.speech_engine.setProperty("volume", 0.92)
            self.speech_engine.say(text)
            self.speech_engine.runAndWait()
        except Exception as exc:
            self.events.put(("error", f"Text-to-speech is unavailable: {exc}"))

    # Poll worker events and update the interface on Tk's main thread only.
    def _drain_events(self) -> None:
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == "status":
                    self.set_status("LISTENING", value)
                elif kind == "command":
                    self._set_text(self.command_text, value)
                    self.set_status("COMMAND RECEIVED", "Processing your request.")
                elif kind == "reply":
                    self._set_text(self.reply_text, value)
                elif kind == "error":
                    self.set_status("ATTENTION", value)
                elif kind == "stopped":
                    self.listening = False
                    self.listen_button.configure(state="normal", text="START LISTENING")
                    if not self.root.winfo_exists():
                        return
                    if self.stop_event.is_set():
                        self.set_status("STANDBY", value)
        except queue.Empty:
            pass
        if self.root.winfo_exists():
            self.root.after(100, self._drain_events)

    def close(self) -> None:
        self.stop_event.set()
        self.root.destroy()


def main() -> None:
    """Create the GUI and enter Tk's event loop."""
    root = tk.Tk()
    TonyVoiceAssistant(root)
    root.mainloop()


if __name__ == "__main__":
    main()
