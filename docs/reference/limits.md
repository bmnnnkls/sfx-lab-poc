# Known limits

Deliberate limits of the proof of concept. Accepted performance limits are in [STATUS.md](../STATUS.md#accepted-limits).

* Layouts are mono and stereo only: a track, a return and a group bus choose one, the master is stereo, the bounce and the
  device output are two channels, and a device with fewer channels than asked plays a downmix. Inside a graph a wire
  carries up to 16 channels, but no picker reaches more than two; quad, 5.1, 7.1, 7.1.4 and ambisonics are types, tables and
  tests. A file of more than two channels plays its stored average, mono.
* One clip plays per track.
* Voices: at most 32 a track, and a track holds at most 128 copies of its voice stage, its voices times its unison lanes
  (1 to 8), so 32 voices go up to 4 lanes and 16 voices to 8; the sanitizer and the editor lower the count to keep it
  there, and the two spare voices a steal fades into are on top. A rebuild at the cap takes 6 to 7 ms on the audio
  thread (builds are not yet sliced), and a change of the voice count, of the lanes or of the spread across 0 with more
  than one lane cuts the track's notes. A steal takes a released voice, the quietest first, else the oldest held one
  with the lowest and the highest held notes kept when more than two are held; it fades over 3 ms while the note starts
  in a spare, and with both spares fading it is cut. A mono or legato stack remembers 64 held notes. Expression is per
  track: the wheel, pressure and CC 74 reach every voice alike (no MPE).
* Tuning: a project holds at most 64 tuning files, each text (`.scl`, `.kbm`) at most 65536 characters and a scale or
  mapping at most 1024 degrees; a 12-TET reference pitch is 400 to 480 Hz. A tuning is read at the note-on, so a change
  is heard from the next note. A key a `.kbm` leaves out plays nothing, as do the keys outside its first and last. A
  key's pitch must be finite and within −240 to 375 semitones, else the key is unmapped. Scale lock stays 12 keys to the
  octave.
* A preset recall and a library item hold no *Tuning* node's file (`tuningId`), so a recall leaves the node on its file
  and a library item plays 12-TET in another project; a node whose file was removed plays 12-TET. A key held in a mono
  or legato stack that a retune then unmapped comes back at its own 12-TET pitch.
* A change of the lane count, of the voice count, or of `spread` across 0 with more than one lane rebuilds the
  instrument, which cuts the held notes and, on a mono patch, the insert graph's tails ([BACKLOG](../BACKLOG.md) X22).
  With an even lane count the lane 0 that a shared node follows is detuned by `detune / (N − 1)`.
* A glide's shape and arrival depend on how the engine splits its renders at other tracks' note events: a mono glide of
  0.05 s is within 0.12 st of the line at renders of 128 frames and 0.6 st at renders of 7 ([BACKLOG](../BACKLOG.md)
  X21).
* Audio clips have no time-stretch (only re-pitch or original speed), no loop crossfade (a loop whose ends don't
  match will click unless you add fades) and no recording. Trim is non-destructive but there are no separate loop
  points inside the region. An audio clip plays its sample's two channels (a mono sample in both) unless its track's
  `Track in` is set to one channel, which plays their average.
* The piano roll assumes 4/4 for the ruler and its clipboard is not shared with the OS clipboard. Groove tools are
  destructive edits (undoable), not a reusable groove pool; swing and quantize use the toolbar grid, which has no
  triplet options yet.
* Samples keep one or two channels (more are averaged to one); the sampler plays a stereo sample in stereo and anything else,
  that average included, mono. At
  most 120 s / 32 MB per imported file. Sample edits write 32-bit float WAV (a 120 s stereo edit is 46 MB, so dragging
  that file back in from disk is refused by the import cap). Files edits wrote are cleaned up a day after nothing names
  them; imported bytes stay in IndexedDB after a sample is removed from a project (so undo works), with no cleanup yet.
  The engine and the main thread each keep up to 128 MB of decoded audio for undo.
  `decodeAudioData` resamples to 48 kHz, and the sample's reported rate is that decoded rate.
* Sample hashing needs a secure context (https or localhost).
* A node's stage is decided by its type (`shared`) and wiring; there is no per-node override.
* Oscillators are naive (alias at high pitches); no band-limiting or oversampling. Filter cutoff has a linear slider over 20 Hz–20 kHz.
* Launch quantisation is fixed at one bar; no audio/note recording or plugin hosting.
* Note sync reaches nodes that run per voice and read the pitch fact (the filter's key tracking); the Comb takes its
  pitch as a parameter (bind it to `Note.pitch`), and the shared Delay and Ping-pong only know the tempo, not which note
  is playing.
* History is per session (not saved) and does not cover selection or transport.
* One autosaved project per browser. Two tabs on the same site overwrite each other (last write wins).
  `localStorage` holds ~5 MB, plenty for projects, not for samples (see above).
* Targets desktop Chromium/Firefox. Safari/iOS quirks are untested.
