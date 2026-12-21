# Known limits

Deliberate limits of the proof of concept. Accepted performance limits are in [STATUS.md](../STATUS.md#accepted-limits).

* Layouts are mono and stereo only: a track, a return and a group bus choose one, the master is stereo, the bounce and the
  device output are two channels, and a device with fewer channels than asked plays a downmix. Inside a graph a wire
  carries up to 16 channels, but no picker reaches more than two; quad, 5.1, 7.1, 7.1.4 and ambisonics are types, tables and
  tests. A file of more than two channels plays its stored average, mono.
* One clip plays per track.
* Voices: at most 32 a track, and a track holds at most 128 copies of its voice stage, its voices times its unison lanes
  (1 to 8), so 32 voices go up to 4 lanes and 16 voices to 8; the sanitizer and the editor lower the count to keep it
  there, and the four spare voices a steal fades into are on top (144 copies at 32 × 4, 160 at 16 × 8). A build at the cap is about 7.1 to 7.2 ms of work at 32 × 4 and 6.5 at 16 × 8 (measured with two spares; the four have 6% and 11% more copies, and read 6 to 12% and 9 to 18% slower on a loaded machine), done in slices
  (a typical one about 0.1 ms; the budget is calibrated to a p99 of 0.3 ms on the flagship, which reads about 0.19; on the shipped content the p99 is about 0.6 ms, accepted for now, BACKLOG X31); a change of the voice count, of the lanes or of the spread across 0 with more than one lane keeps the
  notes that sound ("Editing while it plays" below). A steal takes a released voice, the quietest first, else the oldest held one
  with the lowest and the highest held notes kept when more than two are held; it fades over 3 ms while the note starts
  in a spare, so a chord of up to four notes on a full pool fades every voice it steals; with every spare fading (a fifth steal in one chord) it is cut. A mono or legato stack remembers 64 held notes. Expression is per
  track: the wheel, pressure and CC 74 reach every voice alike (no MPE).
* Tuning: a project holds at most 64 tuning files, each text (`.scl`, `.kbm`) at most 65536 characters and a scale or
  mapping at most 1024 degrees; a 12-TET reference pitch is 400 to 480 Hz. A tuning is read at the note-on, so a change
  is heard from the next note. A key a `.kbm` leaves out plays nothing, as do the keys outside its first and last. A
  key's pitch must be finite and within −240 to 375 semitones, else the key is unmapped. Scale lock stays 12 keys to the
  octave.
* A preset recall and a library item hold no *Tuning* node's file (`tuningId`), so a recall leaves the node on its file
  and a library item plays 12-TET in another project; a node whose file was removed plays 12-TET. A key held in a mono
  or legato stack that a retune then unmapped comes back at its own 12-TET pitch.
* A preset keeps its own voice settings and route depths, in a project, in the library, in a bundle and when it is inserted.
  A recall leaves the track's voice settings as they are (they are values, not structure), so recalling a preset onto a track
  does not set its glide or its mode; inserting it does.
* A library catalog saved before catalog version 3 is set aside (`catalog/pre-v3`) as a record, not a way back: sample
  cleanup protects only the samples the current catalog names, so a file an edit wrote that only the set-aside catalog
  names is deleted once it is a day old ([persistence](../architecture/persistence.md), BACKLOG L11). The way back to
  such a library is a bundle exported before the update, read by the version that wrote it.
* A project holds at most 128 presets and 64 stored revisions of their graphs ("Project preset limit reached (128)", "Asset
  revision limit reached (64)", `preset/assets.ts`). A preset whose voice settings or route depths differ from the stored copy's
  takes a revision of its own, where presets of one patch used to share one, so the 64 revisions can run out before the 128
  presets.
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
* The oscillator is band-limited (its edges and corners corrected, two frames late; ADR-0011 rule 1) and runs at 2× when the
  project's quality is *High* (*File → Sound quality…*). Its *Lo-fi* switch plays the naive waves, which alias at high pitches.
  At *Normal* the sidebands its `fm` and `pm` inputs make are not band-limited, so FM at 1× folds back (*High* folds fewer of
  them, not none); a pulse thinner than 0.2 or wider than 0.8 and a hard-synced wave can alias more than the 50 dB the other waves
  hold at 48 kHz (about −41 dB, and −43 to −53 dB by the ratio and the pitch; BACKLOG X33, X34); a saw or pulse started from rest has an uncorrected first
  edge (BACKLOG X38). Under *High* the corrected waves peak higher (a saw 1.42 against 1.11), so an export at *High* near 0 dBFS
  can clip where *Normal* does not (BACKLOG X35).
  The filter runs at 2× under *High* too, its drive and its filter together; at *Normal* its drive's aliasing is lowered by
  first-order ADAA only, and every other node runs at 1× with no band-limiting. Filter cutoff has a linear slider over 20 Hz–20 kHz.
* A change of the sound quality is a structural edit of every graph that holds an oscillator or a filter: while it plays, those
  graphs dip for about 10 ms, the oscillators restart their phase and the filters their state; every other node, its delays and
  its tails, goes on. The dialog offers *Normal* and *High*; a file at *Draft* plays as *Normal*.
* At `res` 1 the filter's lowpass, highpass and bandpass whistle at the cutoff (about −6 dBFS once their input stops) and never
  sleep. Over `res` 0.95 a loud input is held back towards what 0.95 gives it (never quieter than there), so on a hot signal the top
  of the knob adds little until the sound decays, and a loud chord around the cutoff gains some intermodulation (about −30 dBc at
  0.98). At 24 dB only the second filter self-oscillates. The notch, peak, all-pass and shelves stop at Q 50.
* The reverb's predelay glides to a new value, 99% of the way in 0.1 s, so moving it bends the pitch of what passes through for a
  moment, as a tape delay's time knob does. Under a curve or a route it trails the curve by about 36 ms. A jump (a preset change,
  a stepped curve) comes to rest after about 0.3 s and swoops in pitch on the way; one of more than 40 ms runs the read backwards
  for a moment or, downwards, folds its highs back (BACKLOG X44).
* A mute, an unmute or a solo fades over 5 ms, so an exposed sub-bass muted at its peak still thumps softly (BACKLOG X45).
* Launch quantisation is fixed at one bar; no audio/note recording or plugin hosting.
* Note sync reaches nodes that run per voice and read the pitch fact (the filter's key tracking); the Comb takes its
  pitch as a parameter (bind it to `Note.pitch`), and the shared Delay and Ping-pong only know the tempo, not which note
  is playing.
* History is per session (not saved) and does not cover selection or transport.
* One autosaved project per browser. Two tabs on the same site overwrite each other (last write wins).
  `localStorage` holds ~5 MB, plenty for projects, not for samples (see above).
* Targets desktop Chromium/Firefox. Safari/iOS quirks are untested.
* **Editing while it plays.** A structural edit (a wire, a node, a module's definition, a channel, a layout, a structural
  parameter, the voice or lane count, a control's range edited between 0 to 1 and −1 to 1 while it feeds a route with a
  set polarity) is built beside the running graph and installed by node identity under a dip of about 10 ms
  ([graphs and nodes](../architecture/graphs-and-nodes.md#building-and-installing-a-graph)); the notes and tails of what the
  edit did not change go on. What the edit leaves out:
  * **It is heard late, and a track added while playing is silent until it is built.** An 80-node patch at 32 voices takes about
    160 ms to build in full; an edit is heard once the voices that sound are built, and edits faster than a build starve the voices built after the install (measured with two spares, when the patch had 34 slots, not 36: at an edit every 80 ms only 16 were built, and the others stay unbuilt until the edits stop). A note played meanwhile steals
    earlier than the count suggests.
  * **A third note within about one voice's build of an install cuts, and a chord of four there loses a note.** The install
    builds one free voice and one spare before it: the first note after it takes the free voice, the second fades into the spare, the
    third steals with a cut, at full level, until a second spare is built (3 blocks for the 80-node patch at 32 voices, 4 when
    the edit was heard, 8 blocks, 21 ms, at 32 voices of 4 lanes). A chord of four new notes there plays 5 of 7 notes where an
    instrument built whole plays 7: the fourth steals the first before it has sounded. These figures were measured with two spares. Two steals in one block as a heard install's
    duck rises read −57.0 dBFS at 48 kHz (−62.6 at 44.1, −76.4 at 96), over the steal's −60.
  * **Lanes added under a held note are new instances that attack** (an envelope starts, a sampler plays from its start); lanes added to
    a voice that has been released stay silent and lower its release tail by their lane gain (3 dB at 2 lanes, 6 dB at 4), where a
    voice built whole at those lanes would not. Lanes are renumbered by index: from 2 to 3 lanes lane 1 goes from −1 to +1, a chirp with
    no step. A voice count lowered and then raised again does not bring back the notes already faded.
  * **A few changes are not installs and stay outside the rule that no step enters a state:** a live `track/setSample` (the sampler
    switches at its playing position, −14.7 dBFS in the probe, replayed by a delay at −41.8 against −69.2) and an edit of a tuning file's
    data (`tuning/setFile`); a kept sampler's own switch falls at the bottom of the dip, and a one-shot past the new sample's end is
    silent until its next note. A comb's pitch change glides (99% of the way in 7.6 ms), so its loop does not step; a jump up rings
    the shorter loop on what the old ring left in its line, which lifts a bright ring's highs for a moment (−20 to −27 dBFS above
    8 kHz in the tests, against about −79 held). A *Tuning* node's pitch output wired straight into a delay's or a filter's audio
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

## Switching parts off

What the engine gives up when a part is not running ([graphs and nodes](../architecture/graphs-and-nodes.md#switching-parts-off),
[ADR-0008](../decisions/adr/0008-switching-parts-off.md)). None of it is reached by the shipped content, which switches nothing
and uses no routing node, but the effects in its returns, buses and inserts do sleep.

**Sleep and tails**

* Sleep cuts what is left of a tail. A tail is declared down to −80 dB, so a node that sleeps leaves at most −80 dBFS after a full-scale
  input and less after a quieter one; the −100 dBFS of the entry scan is the input's threshold, not a bound on the output.
* An amplifying node with no tail (a *Gain*) fed a quiet input stops at once, so what it would have played of that input is cut whatever
  its gain. Input under −100 dBFS that arrives while a node is stopped is dropped.
* A sleeping or dormant node's watched values stand still, and so do an unheard node's. A route from a meter that is not running reads 0 dB.
* Silence does not pass a node that has no switch (math, logic, a control): what it writes is running, so what follows it is awake.
* A node that has never been fed runs one block and stops in the second (the other velocity layer's switchless filter in a voice
  that starts from silence). In a chain behind a switched-off part only the first node stops in the second block: the node after it
  waits out its own tail, because the first node's one block counts as feeding it.
* A node with a read value output (a meter, the follower, the pitch detector, a compressor whose `gr` is wired) or a tail at the 30 s cap
  has no forward dormancy: it runs while its input is silent.
* A global stage's producer that wakes is seen by its readers a block early (counters only, no sound).

**Wake**

* The first block of a voice that starts from silence, and of a stage, runs every part that is not switched off. The walks work from the
  second block, so a part that turns out dormant runs once; a routing node reads its choice from frame 0, so an unselected branch runs
  one block and is not heard.
* An effect that was dormant wakes empty. A delay or a reverb that nothing listened to does not return with the echoes it would have kept
  and builds its tail again from the wake (a reverb read again after 100 ms is silent for its first 50 ms). At a voice's next start from
  silence it is reset too, with no fade there: a free-running oscillator straight into a comb or a resonant filter then enters it at its
  running phase, and the engine ticks (worst a second difference of −9.5 dBFS on a comb at feedback 0.95, where a new voice reads
  −46.0; also where the node's own switch was off at the last note). An oscillator set to *Retrigger: note* restarts at its phase at
  each note, one frame into the voice's first block; whether that takes the tick away is not measured (BACKLOG X29).
* A loop that cancels itself in its steady state (a delay at mix 0.5) is up to 9.5 dB louder than a render with no walks until it has filled,
  for one loop time.
* A node that wakes takes its wired parameters from their sources' frame 0 in that block, where a render with no walks is mid-ramp. A
  modulator on a compressor's threshold or make-up departs from the awake render in the first one or two blocks of a wake (worst measured
  −26.3 dBFS, an LFO at 20 Hz on the make-up).
* A latency line starts from silence at a wake. A binding whose source is switched off while its reader is dormant holds 0 at the
  reader's wake. A use read on in a voice's first block resets the members that declare a tail whatever the time since they last ran
  (a voice's clock stands still while it is idle).
* An envelope that was dormant hears a note-off late. A voice whose boundary outputs are dormant ends earlier, so voice allocation can
  differ from a render with no walks.
* A delay or a reverb in the shared stage whose reader is switched by a voice's velocity wakes a block late with its input faded: the
  echo's onset is missing for about 130 frames.
* A free-running LFO or oscillator resumes at its frozen phase after its switch or its use's, or after dormancy, so a tempo-synced LFO is out of phase with
  the transport afterwards: a synced LFO counts its cycles from its own start, not from the song's beat ([BACKLOG](../BACKLOG.md) X36).
* A compressor that was dormant (backward dormancy, its own switch, a module use) resumes with its gain reduction frozen and swells back
  over about 300 ms: it declares no tail. A compressor that silence is about to stop stays awake until it has let go of its gain
  reduction instead: after 0 dBFS it stays awake 0.139, 3.317 and 13.816 s at release 5, 120 and 500 ms, and a quiet input that is not
  exactly zero keeps a peak compressor awake while its follower is above 1e-12 (in both modes: the RMS mode's 1e-6 is its input level, not the state's). That costs CPU only, and what
  follows a compressor stays awake with it.

**Module uses**

* A pair is not passed where its crossing buffer is also exposed with another pairing: in that graph the use's output is silent while it
  is bypassed.
* A member in a later stage than the use's boundary that reads the point passes the use's fade twice, for the fade's length.
* A switch inside a use that is bound to the use's own output can switch up to about 10 ms early or late; the level difference makes no click.
* A use's bypass keeps the sources of its inputs awake whether or not its output is read.
* *Pan* bypassed at the centre passes a mono input at unity in both channels, 3 dB above its running level, as the downmix table maps it.

**Note effects and modules**

* A key held across a note effect's switch sounds again at its next press, not at the switch.
* A source inside a note module passes nothing through the module's exits while the module is not running.

**Routing nodes**

* The 50 ms rule wakes every wired branch of a routing node, and for the router every output's readers, for about 19 blocks after any move.
* An *Audio switch*'s downstream wakes a block after it turns on, when the signal arrives. A routing node in the global stage makes nothing
  dormant.
* A routing node switched back on by its own `active` resumes its old choice and then crossfades. A binding from a router's output reads
  its zeros, not a hold. A fade time of 0 is a hard cut. No routing node offers bypass.
* The *Crossfader* makes a ripple at the block rate under fast modulation: −87.4, −69.0 and −50.1 dBFS for an LFO at 2, 10 and 30 Hz.

**The patcher**

* With no voice sounding, a switch bound to a global-stage source shows its stored value on the card where a voice would read the source's
  frame 0: a card bound to a control at 0 reads idle, off for the note, idle again.
