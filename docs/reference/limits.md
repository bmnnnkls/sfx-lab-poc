# Known limits

Deliberate limits of the proof of concept. Accepted performance limits are in [STATUS.md](../STATUS.md#accepted-limits).

* Layouts are mono and stereo only: a track, a return and a group bus choose one, the master is stereo, the bounce and the
  device output are two channels, and a device with fewer channels than asked plays a downmix. Inside a graph a wire
  carries up to 16 channels, but no picker reaches more than two; quad, 5.1, 7.1, 7.1.4 and ambisonics are types, tables and
  tests. A file of more than two channels plays its stored average, mono.
* One clip plays per track.
* Voices: at most 32 a track, and a track holds at most 128 copies of its voice stage, its voices times its unison lanes
  (1 to 8), so 32 voices go up to 4 lanes and 16 voices to 8; the sanitizer and the editor lower the count to keep it
  there, and the two spare voices a steal fades into are on top. A build at the cap is 5 to 7 ms of work, done in slices
  (a typical one about 0.1 ms; the budget is calibrated to a p99 of 0.3 ms); a change of the voice count, of the lanes or of the spread across 0 with more than one lane keeps the
  notes that sound ("Editing while it plays" below). A steal takes a released voice, the quietest first, else the oldest held one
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
* With an even lane count the lane 0 that a shared node follows is detuned by `detune / (N − 1)`.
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
* **Editing while it plays.** A structural edit (a wire, a node, a module's definition, a channel, a layout, a structural
  parameter, the voice or lane count) is built beside the running graph and installed by node identity under a dip of about 10 ms
  ([graphs and nodes](../architecture/graphs-and-nodes.md#building-and-installing-a-graph)); the notes and tails of what the
  edit did not change go on. What the edit leaves out:
  * **It is heard late, and a track added while playing is silent until it is built.** An 80-node patch at 32 voices takes about
    160 ms to build in full; an edit is heard once the voices that sound are built, and edits faster than a build starve the voices built after the install (at an edit every 80 ms only 16 of 34 slots are built, and the other 18 stay unbuilt until the edits stop). A note played meanwhile steals
    earlier than the count suggests.
  * **A third note within about one voice's build of an install cuts, and a chord of four there loses a note.** The install
    builds one free voice and one spare before it: the first note after it takes the free voice, the second fades into the spare, the
    third steals with a cut, at full level, until the other spare is built (3 blocks for the 80-node patch at 32 voices, 4 when
    the edit was heard, 8 blocks, 21 ms, at 32 voices of 4 lanes). A chord of four new notes there plays 5 of 7 notes where an
    instrument built whole plays 7: the fourth steals the first before it has sounded. Two steals in one block as a heard install's
    duck rises read −57.0 dBFS at 48 kHz (−62.6 at 44.1, −76.4 at 96), over the steal's −60.
  * **Lanes added under a held note are new instances that attack** (an envelope starts, a sampler plays from its start); lanes added to
    a voice that has been released stay silent and lower its release tail by their lane gain (3 dB at 2 lanes, 6 dB at 4), where a
    voice built whole at those lanes would not. Lanes are renumbered by index: from 2 to 3 lanes lane 1 goes from −1 to +1, a chirp with
    no step. A voice count lowered and then raised again does not bring back the notes already faded.
  * **A few changes are not installs and stay outside the rule that no step enters a state:** a live `track/setSample` (the sampler
    switches at its playing position, −14.7 dBFS in the probe, replayed by a delay at −41.8 against −69.2) and an edit of a tuning file's
    data (`tuning/setFile`); a kept sampler's own switch falls at the bottom of the dip, and a one-shot past the new sample's end is
    silent until its next note. A comb's own period jumps at a pitch change (an octave's tuning change reads −39.9 dBFS at the first
    echo behind it: [BACKLOG](../BACKLOG.md) X26). A *Tuning* node's pitch output wired straight into a delay's or a filter's audio
    input steps unfaded; nobody patches that for sound. Two mono-source cases with tones hotter than −20 dBFS read −58.1 to −59.6
    dBFS from the insert graph's duck, inside the rule's bound, which is relative to the dip's corner.
  * **An edit leaves garbage.** An edit of the 80-node patch at 32 voices allocates about 8 MB of heap and 2 MB of buffers and leaves
    about 4 MB and 2 MB live until the old generation is collected; the collections fall in the worklet's callbacks (major ones of 1 to
    6 ms, 20 to 28 a minute at an edit every 200 ms) and no run of the trace underran. A build that throws after its install leaves
    the instrument with the voices built so far until the next build.
  * **A lane's hand-back in a target's first block ramps.** An automation lane that stops at a frame after 0 of the block the target
    is first planned in (the strip's volume and pan, a send, a graph parameter, the master fader) ramps from the lane's last value
    from that frame, where it jumped; expression lanes (bend, pressure, CC) are heard at the last value written in the block's
    planning, where each horizon heard its own, which differs only in a block with several horizons; the audition note counts down
    per block. All three are renders of a few ten-thousandths, and the shipped content sounds the same.
  * **An event on one track no longer splits the others:** parameter ramps in insert graphs, shared effects, strips and the master run
    over whole blocks, so a render with modulation there differs by little from one made with every track split at every note.
