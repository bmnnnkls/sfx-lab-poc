---
status: active
date: 2026-11-17
note: "Research and a first brainstorm with the owner, two directions and their fusion. Nothing decided, scheduled or built. Web sources read 2026-11-17; WebMCP is a moving draft, so re-check its API before building."
---
# WebMCP and a learning lab

Two directions, looked at apart and then together:

1. **WebMCP**: the app hands its own tools to an AI agent, so the agent works through the app's real operations
   instead of clicking and taking screenshots.
2. **A learning lab**: lessons, drills, masteries and an AI tutor, for SFX Lab itself and for sound design, synthesis and
   audio engineering in general.

The short version: SFX Lab suits both unusually well, for the same reasons. It already has a command registry with ids
and *why it is disabled* texts, pure edit operations in `core`, one project as the single source of truth with undo,
plain-language docs for every node, port and parameter (`core/dsp/node-docs.ts`), and a deterministic offline render
(`renderProject`) plus an FFT and analysis nodes. Those same pieces are what a WebMCP tool surface needs, what an auto-graded
exercise needs, and what a tutor needs to see and hear the learner's patch. **One tool registry can serve three
consumers**: an outside agent (over WebMCP), a built-in tutor (an LLM in the page), and the lesson engine's checks.

## The brainstorm so far (2026-11-17)

What came out of talking it through with the owner. Parts 1 to 3 below are the research it started from.

**The principle.** The agent opens doors; you walk through them. It enables, offers several options rather than one
answer, may be a teacher, and feeds creativity instead of steering people into fixed tracks. *AI isn't the artist,
it's the amplifier* (Nobody & The Computer, below).

**Who it is for.** People learning the app and sound design in general, and trying to make music.

**What the agent is for** (no judgement yet, all still open):

* **Things to play with, pick from and change**: variations of a MIDI clip in empty session slots, auditioned by
  launching them; sounds and patches the same way.
* **Finding things in the library**, by description and by how they sound.
* **English to a node-graph prototype**, as a starting point to change by hand.
* Seeds the owner liked: an agent as a bandmate; "make it sound like this" from an audio file; presets the agent finds by
  exploring a patch overnight; "what does this knob do here", shown on your own patch.

**A reference: [Nobody & The Computer](https://www.youtube.com/@nobodyandthecomputer)** (YouTube, AI music). In
[JazzGPT](https://www.youtube.com/watch?v=AUQqR6zVHGU) an LLM composes in a text notation made for it (harmony per bar
apart from melody; beat positions with small decimal offsets for feel; a fixed role; a simple and an interactive mode),
then a person "massages" the MIDI in a DAW. Wrong output is part of the fun ("Claude jazz"). His pipeline is copy and
paste (text, app, MIDI file, DAW); tools in SFX Lab would write straight into a slot, playing on a real instrument at
once. Our score DSL (`core/examples/score.ts`, with swing, drift and dynamics) is already that kind of notation, and the
patch DSL (`core/examples/builder.ts`) its match for sounds. In [AI Voder](https://www.youtube.com/watch?v=ORjSGMXAKiw)
he vibe-codes the 1939 speech synthesizer (a buzz or a hiss through ten band-pass filters), which SFX Lab could build
from its own nodes.

**Learning: trees as a guide, open world allowed.**

* There has to be a balance between exploring and teaching solid basics (oscillators, FM, filters, curves, theory).
* Skill trees, several of them, as a guide and never mandatory. You can go open world and still stumble on a hint;
  achievements work, for some people at least.
* **The trees are the map, a self-writing lab notebook fills it in.** Follow a tree with short lessons on the basics,
  or play freely: whatever you discover (an LFO into a filter: "you made a wah, here's why") lights up its node either
  way, and the tree shows what is next door ("you know filters; FM is over there").

**Learning styles and backgrounds.** The LLM changes how something is explained; the tools make sure it is shown on
your own patch. A filter for a musician is the tone knob on a guitar, for an engineer a curve and a formula, for someone
who learns by ear the same note before and after; through the tools the agent turns your cutoff knob, highlights it and
plays the difference. The same content, an explanation that fits the person.

**Hosting on GitHub Pages, bring your own model.** No server of ours in any of these; the tools are the same in all
three, only the connection to the model changes:

1. **WebMCP**: the user's agent calls the page's tools (Chrome with a flag, ChatGPT's desktop browser, Claude Code
   through Chrome DevTools MCP).
2. **Bring your own key**: the key stays in the browser; the page calls Anthropic, OpenAI or OpenRouter directly.
3. **Local models**: Ollama on the user's machine, or a small model in the browser (WebGPU, Chrome's built-in model).

WebMCP's reach is still small, so bring-your-own-key probably reaches the most people today.

**Parked: the WebMCP tool design.** Eight questions, sketched and not discussed yet: who uses it first (developers
driving the app from Claude Code, or users); generic tools over actions and commands (`list_actions`, `run_action`,
`run_command`) next to curated ones; reading and writing patches in the builder DSL's shape as one undo step
(`editPatch` takes a pure function); listening as numbers from an offline render in a worker; trust (an undo step per
call, an activity strip, consequential and untrusted annotations); a fixed tool set rather than one that follows focus;
a registry in `state/agent-tools` with an adapter in `app/`; tests through vitest and agent tasks checked by render.

**What to teach**: [a sound-engineering curriculum, and which parts fit the lab](REPORT-sound-engineering-curriculum.md).

**Not explored yet**: the fusion ideas in Part 3, gamification details, the AI tutor's strictness, content authoring.

---

## Part 1: WebMCP

### What it is, as of November 2026

WebMCP is a W3C Community Group draft (Web Machine Learning CG), led by Chrome, with Microsoft involved. Despite the name
it is **not** the MCP wire protocol: a page registers JavaScript functions with a name, a description and a JSON Schema,
and an agent running in the browser (built in, or an extension) can list and call them. The tools run in the page, with
the user's session and the page's state.

* **Imperative API.** `document.modelContext.registerTool({ name, title?, description, inputSchema?, outputSchema?,
  annotations?, execute })`, which returns a promise. `execute(input, { signal })` returns anything; the agent receives
  it as a string. Registration options take an `AbortSignal` (aborting unregisters) and `exposedTo` (other origins).
  A `toolchange` event fires on register and unregister, so **the tool set can follow what the user is doing**.
  `getTools()` and `executeTool()` exist for testing and for in-page consumers.
* **The location moved.** The getter moved from `navigator.modelContext` to `document.modelContext` (spec PR merged in
  May 2026). Chrome kept `navigator` as a deprecated alias for a while; blogs disagree on when it stops working. Earlier
  `provideContext()` / `clearContext()` are gone. Most guides on the web are out of date.
* **Annotations** (all default false): `readOnlyHint`, `untrustedContentHint` (output carries text the page doesn't
  vouch for), `consequentialHint` (agents may ask the user to confirm), `debugging`.
* **Declarative API.** `<form toolname tooldescription>`, field descriptions from `toolparamdescription`, a label or
  `aria-description`; `toolautosubmit`; `SubmitEvent.agentInvoked` and `respondWith()`; `:tool-form-active` CSS. Chrome
  documents it, but the spec section is still a TODO. Little use to us: almost nothing in SFX Lab is a form.
* **Security model.** Same origin by default; cross-origin needs `exposedTo` and `fromOrigins`; iframes need
  `allow="tools"`; `Permissions-Policy: tools=()` turns it off. The spec names tool poisoning, output injection, intent
  misrepresentation and over-parameterization as threats, and says plainly that consent handling is still open. Chrome's
  guide suggests length limits (about 500 characters a description, 150 a parameter, 1.5 K an output).
* **Tool design guidance** (Chrome's best practices). No maximum number of tools, but each costs context; one function per
  tool, no overlap; name the action, not "start the process of"; validate in code, not only in the schema; test with
  evaluations (an agent doing tasks), not only unit tests.

### Who can call the tools today

| Consumer | Status (Nov 2026) |
|---|---|
| Chrome | Origin trial from Chrome 149 (one source: through 156); `chrome://flags/#enable-webmcp-testing` for local work. Chrome's *Model Context Tool Inspector* extension and an example agent extension for testing. |
| Gemini in Chrome | Announced as a consumer; not confirmed shipped. |
| Edge | Experimental (flag or origin trial; sources disagree on the version). |
| ChatGPT / Codex | OpenAI's desktop built-in browser calls site tools since August 2026 (Work plans, with limits); not form tools, not iframes. |
| **Claude Code** | **Through Chrome DevTools MCP**: an experimental category (`list_webmcp_tools`, `execute_webmcp_tool`) behind flags on the server and on Chrome. Third-party sources only; check the official DevTools MCP docs. |
| Claude in Chrome | No native discovery as of the latest issues we found. |
| Firefox / Safari | No implementation. WebKit's standards position is reported as *oppose*, Mozilla's as neutral. |
| Polyfill | `@mcp-b/webmcp-polyfill` (spec surface) and `@mcp-b/global` (plus an extension runtime and a local relay to desktop agents). Community project; the relay extension is not open source. |

So: real but early, Chromium-only, and the API still moves. The polyfill plus Chrome DevTools MCP is enough to drive
the app from Claude Code **today**, which matters for development whatever happens to the standard.

### Why SFX Lab fits

| What WebMCP needs | What SFX Lab already has |
|---|---|
| Named operations with descriptions | `Command`s with stable ids, categories, titles, `enabled`, `applies` and a tooltip that says why something is disabled; `describeActions` for a subject's actions (`state/commands`, `state/actions`). |
| Safe, checkable edits | Pure edit functions in `core/patch` and `core/project`; the project is the one source of truth and the engine mirrors it through `diffProject`, so an agent can't desync the audio thread. |
| Undo for agent mistakes | `core/history`: every agent call can be one undo step, or a batch one step. |
| Descriptions an LLM can use | `node-docs.ts`: what every node, port and parameter is for, in plain sentences (about 800 lines). |
| A way for the agent to check its work | `renderProject` is pure `core` and deterministic (the golden harness relies on it); `core/spectrum` has an FFT and an STFT; analysis nodes measure level, pitch and envelopes. **An agent could "listen" by asking for numbers.** |
| A narrow tool set per moment | The focus subjects (`focusSubjects`, `selectionSubjects`) say what the user is looking at; `toolchange` can follow them. |

### A first tool surface (sketch)

Grouped by risk, each group an annotation:

* **Read** (`readOnlyHint`): `project_summary` (tracks, scenes, tempo, tuning), `get_patch` (a track's nodes, wires,
  values, in a compact text form), `list_node_types` and `describe_node` (from `node-docs.ts`), `get_clip_notes`,
  `get_selection`.
* **Edit** (one undo step each): `add_nodes`, `connect`, `set_params`, `remove_nodes`, `write_notes`, `set_tempo`,
  `add_track`. Better as **one `edit_patch(ops[])`** call taking a list of operations and applying them as one step, so an
  agent builds a voice in one call and the user undoes it in one key.
* **Play and listen**: `play_scene`, `stop`, `render_and_analyze(target, seconds)` returning loudness, peak, spectral
  centroid and band energies over time, detected pitch, onsets: a few hundred characters of numbers, inside the output
  limits. Rendering offline in a worker keeps the live engine untouched.
* **Consequential** (`consequentialHint`): `load_example`, `clear_track`, `delete_track`, anything that replaces the
  project.
* **Untrusted output** (`untrustedContentHint`): anything returning names, notes or comments from an imported
  `.sfxlib` bundle or someone else's project: a shared file is a prompt-injection channel.

### What it would be good for

* **Sound design by description**: "make the bass darker and rounder", "build a supersaw pad", "turn this into a
  module with three knobs". The agent edits; the user listens and undoes.
* **Mix help that measures**: "why is the low end muddy?" The agent renders the tracks, compares band energies, proposes
  cuts, applies them on a yes.
* **Variations and batch work**: render ten seeded variations of Glass Rain's bells as WAVs; rename and colour tracks.
* **Developing SFX Lab itself.** Claude Code driving the running app through its own tools instead of screenshots and
  coordinates: exploratory testing, reproducing a bug from a description, checking that a feature works. This pays off
  even if no user ever brings an agent.

### Where it would live

A new registry of agent tools, independent of how they are called, and thin adapters per consumer:

```
            state/agent-tools   (pure: name, description, schema, annotations, run(ctx, input))
               │      built on commands, actions and core edit functions
     ┌─────────┼──────────────────┬────────────────────┐
     ▼         ▼                  ▼                    ▼
  WebMCP    in-page LLM        vitest              lesson engine
  adapter   (tool use from     (call tools         (checks are read
  (app/)    the Claude API)    directly)            tools; Part 2)
```

The registry is `state`-level (it needs the stores, not React). The WebMCP adapter sits in `app/` behind a feature check
and registers or unregisters as focus changes. The architecture test keeps the layering honest.

### Risks and open questions

* **API churn**: one adapter file absorbs it; the polyfill keeps it working off-flag.
* **Who brings the agent**: only Chromium and some agents today. Fine for development; thin for users.
* **Reach vs. a built-in assistant**: an in-page assistant (bring your own API key, the Anthropic API allows browser
  calls with an explicit header) reaches every browser but needs a key or a proxy, and SFX Lab is a static site on
  GitHub Pages with no backend. WebMCP costs nothing to host: the user's agent pays.
* **Context cost**: 70+ node types, many commands. Keep the always-on set small and let `describe_node` and focus-driven
  registration carry the rest.
* **Audio-thread safety**: nothing new reaches the worklet; edits go through the project like a click.

**Cheapest first step:** the registry with six read tools and `edit_patch`, the WebMCP adapter with the polyfill, and
one Claude Code session driving the app through Chrome DevTools MCP to build a patch from a sentence. About a day or two.

---

## Part 2: A learning lab

### What exists, and what each gets right

| Product | What it does | Lesson for us |
|---|---|---|
| **Ableton Learning Synths** (free, browser) | Short interactive steps on one two-oscillator synth; a playground; recipes. | Tiny steps, immediate sound, no install. Stops at the basics. |
| **Syntorial** | Hear a hidden target patch, match it on a built-in synth by ear; 129 challenges, videos, quizzes, then "on your own" in a real synth. | **Matching a target by ear is the best-reviewed method.** Transfer to a real tool is an afterthought there; for us it would be the tool itself. |
| **SoundGym** (browser) | Ear-training games for EQ, compression, width, delay; *EQ Mirror* scores how close your EQ is; ranks, coins, weekly contests. | Scored closeness, short daily drills, deliberate practice. |
| **The Signal State** (Steam) | Zachtronics-style puzzles on a modular synth; 40+ puzzles; later a sandbox. | Signal flow as puzzles works; reviewers fault it for having no real audio and being rigid. |
| **Melodics, Yousician, Duolingo Music** | Daily goals, streaks, leaderboards. | Retention works; Rocksmith players treated it as a game rather than learning; streaks can pressure. |
| **Math Academy** | A knowledge graph of prerequisites, mastery gates, spaced review that flows through the graph. | The model for masteries: review per skill, prerequisites as a graph. |
| **Khanmigo** | A Socratic tutor that doesn't give answers. | Long prompts get ignored; learners without scaffolding get stuck, quit, or ask another chatbot. Needs graduated hints. |
| **Harvard physics RCT** (2025) | A structured AI tutor beat an active-learning class: median gains more than double, in less time. | Works when the tutor is **structured and scaffolded**, not an open chatbot. Two short lessons, one course. |

### What the evidence says about gamification

* A modest average positive effect on learning, which corrections for publication bias shrink.
* **Points and badges alone don't stand out**; game fiction and a mix of competition and collaboration help more.
  Expected tangible rewards can undermine intrinsic motivation (overjustification); informative feedback strengthens it.
* So: **make the activity itself the game.** Matching a sound by ear already is one. Mastery should be earned by
  doing the thing, and rewards should be information ("your cutoff is half an octave high") rather than coins.

### What SFX Lab has that the others don't

* **The lesson runs in the real instrument.** Syntorial's synth and Ableton's toy synth are not where you make music;
  here the exercise, the playground and the production tool are the same workbench. Transfer for free.
* **Auto-grading by sound.** Deterministic render plus the FFT: compare the learner's render to the target's
  (multi-resolution spectral distance is the research default, MFCCs as a helper; watch for scores that can be gamed) and,
  where the target patch is known, compare parameters too, which also gives specific feedback.
* **Depth from first oscillator to DSP theory**: 70+ node types, modulation, unison, tuning with Scala files, effects,
  a mixer, sequencing, generative patches. Few tools span "what is a sine" to "why does this saw alias".
* **The name.** *SFX* Lab: game and film sound effects (a laser, a coin pickup, a door creak, footsteps, UI clicks) are an
  under-served and fun curriculum, and short briefs suit daily challenges.
* **Content as code.** Examples and starters are already written with a DSL; lessons can be too, with checks as tests.
  `.sfxlib` bundles could carry lesson packs.

### A curriculum map (skill tree)

```
Sound basics ─┬─ Oscillators ─┬─ Filters ─── Envelopes ─── LFOs & modulation ─┬─ FM / additive
(pitch, dB,   │  (waveforms,  │                                              ├─ Unison & width
 harmonics)   │   harmonics)  └─ Noise ─── SFX: impacts, whooshes, lasers ───┤
              ├─ Sampling ─── Sample editing                                 ├─ Generative patches
              ├─ Effects: delay ─ reverb ─ EQ ─ compression ─ sidechain ─────┤
              ├─ Notes: scales, chords, tuning systems, the note graph       └─ Building modules
              └─ Mixing: levels, panning, buses, sends ─── Arrangement
DSP theory (side branch): sampling theorem, aliasing, filters as maths, FFT, feedback
```

### Kinds of exercise

1. **Match the target** (Syntorial): a hidden patch plays; tweak until it matches. Scored by spectral and parameter
   distance, stars by closeness.
2. **Ear drills** (SoundGym): which filter type, which octave, boost or cut, how many voices. Thirty seconds each.
3. **Build to a spec** (The Signal State, with real audio): "a gate that opens only on loud kicks"; Zachtronics-style
   histograms of node count and **CPU cost from our own harness**.
4. **Fix the broken patch**: a patch with a fault (a muted wire, a filter at 20 Hz, a feedback blow-up); debugging is a
   skill.
5. **Recreate a reference**: an open-ended sound from a recording; graded by distance plus the tutor's judgement.
6. **Interactive theory**: aliasing, harmonics and filter responses drawn live from the engine.
7. **Briefs**: a daily SFX brief with a shared seed; optional sharing and voting.

### Masteries and motivation

* **Skills, not lessons, carry mastery**: bronze, silver and gold per skill node from accuracy, speed and economy;
  spaced review per skill (FSRS-style), with prerequisites as a graph so reviewing a later skill refreshes earlier ones.
* **Progressive disclosure** as a reward: a learner path can unlock node families as skills are mastered (always
  switchable off: the full app is one toggle away).
* **Information over coins**: feedback says what is off and by how much; points are optional decoration.
* **Gentle habits**: a weekly goal rather than a guilt-driven daily streak; leaderboards opt in.
* A light **lab fiction**: experiments, apparatus, a notebook of discovered sounds.

### The AI tutor

* **Sees and hears**: reads the learner's patch through the read tools and the render analysis; grounded in
  `node-docs.ts` and the lesson's own notes rather than general knowledge.
* **Graduated hints**: nudge ("listen to the brightness") → concept ("the cutoff sets brightness") → location
  (highlights the knob) → value range → the solution. The lesson sets how far it may go.
* **Points at the UI**: a `highlight` tool pulses a knob or a socket instead of describing where it is.
* **Generates practice**: random target patches within a skill's parameters, checked as solvable by rendering.
* **Short, layered instructions** per lesson (Khanmigo's lesson that long prompts fail), and a way out when the learner
  is stuck, so they don't go to another chatbot for the answer.
* **Hosting**: a static site has no LLM. Options: bring your own key, a small proxy, or the learner's own agent over
  WebMCP (Part 3).

### Product shape

* **A Learn view inside the workbench** (a dockable panel with the lesson, the checks and the tutor), working on a lesson
  project. Cheapest, and the transfer argument depends on it.
* Later, a separate site or app sharing `core` (the [packages proposal](SPEC-packages-and-server-audio.md) is the route).
* Local-first progress (IndexedDB); accounts and sync only if sharing and leaderboards are wanted.

**Cheapest first step:** one lesson, *Match the filter*: five targets on a fixed saw-into-filter patch, graded by
parameter and spectral distance, with stars and one hint level. It proves the lesson format, the grader and the Learn
view.

---

## Part 3: Fusing them

The pieces line up: a **tool** is what an agent calls, what a **check** reads and what a **tutor** uses to see and point.
Build the registry once and everything below is a configuration of it.

### Ideas

1. **The tutor is your own agent.** The app registers `tutor_*` tools over WebMCP: `lesson_state`, `learner_profile`,
   `hint_policy`, `highlight`, `compare_to_target`. Their descriptions carry the pedagogy. No backend, no key in the page:
   the learner's Claude, ChatGPT or Gemini becomes the tutor. Works where WebMCP works; the in-page tutor is the fallback.
2. **Dynamic tools as a guardrail.** In a graded exercise the app *unregisters* the edit tools (`toolchange`): the agent
   can read, explain and highlight, but cannot solve it for you. In free play everything comes back. The app enforces the
   pedagogy instead of hoping the prompt holds, the weak point Khanmigo found.
3. **A curriculum for working with agents.** Lessons on directing an agent for sound: describe a sound precisely, check
   its work by ear and by numbers, undo, refine. A mastery track of its own, and a skill every producer will need.
4. **Agent shows, you do.** The agent builds a sound on a shadow copy while explaining; the learner rebuilds it; the
   checker grades the difference.
5. **Fix the agent's patch.** The agent makes deliberate, lesson-specific mistakes and the learner debugs them (learning
   by teaching).
6. **Tours from any project.** "Explain Low Light's sidechain": the agent walks through the real example with
   `highlight` and `play_scene`, turning every example and library item into a lesson on demand.
7. **Agent-generated exercises.** The agent composes target patches through the edit tools; the app renders them to prove
   they are solvable and estimates difficulty from the parameter distance.
8. **One listener for all.** `render_and_analyze` and `compare_to_target` are the same code for the grader, the tutor
   and an agent checking its own work, so everyone agrees on what "close" means.
9. **The curriculum is an agent benchmark.** Auto-graded targets double as an evaluation suite for the tool surface:
   "can an agent design this sound through our tools?" That is the evaluation-driven testing Chrome's guide recommends,
   and it improves the tools for everyone.
10. **Learning analytics from the undo history.** The steps a learner took, and the agent's calls, show where they
    struggled. Kept local.

### A roadmap that builds each half on the shared part

| Step | What | Rough size |
|---|---|---|
| 0 | `state/agent-tools`: registry, read tools, `edit_patch`, vitest calls them | M |
| 1 | WebMCP adapter + polyfill; Claude Code drives the app via Chrome DevTools MCP | S |
| 2 | `render_and_analyze` and `compare_to_target` in a worker | M |
| 3 | The lesson format and the Learn view; *Match the filter* | M |
| 4 | `tutor_*` tools and hint policies; dynamic registration in exercises | M |
| 5 | An in-page tutor (bring your own key) on the same tools, for browsers without WebMCP | M |
| 6 | Masteries, spaced review, the skill graph; more lessons | L, then content |

Steps 0 to 2 are worth doing for development alone.

### Questions for the brainstorm

* **Who is it for first?** Beginners learning synthesis, game-audio SFX designers, or ourselves (agent-driven
  development and testing)?
* **Mode or product?** A Learn view in SFX Lab, or a separate learning site on the same engine?
* **Which agents do we design for?** WebMCP consumers (Chromium, Claude Code via DevTools MCP, ChatGPT's browser), an
  in-page tutor with a key, or both from the start?
* **How strict is the tutor?** May it ever give the answer? Who decides: the lesson, the learner, a setting?
* **Local-only or accounts?** Progress, sharing, daily challenges and leaderboards need a backend; today there is none.
* **Do lessons gate the app?** Unlocking node families is motivating for beginners and annoying for everyone else.
* **Content at scale:** who writes lessons, and can the agent draft them with a human reviewing?

---

## Sources

WebMCP:
[Chrome: WebMCP overview](https://developer.chrome.com/docs/ai/webmcp),
[imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api),
[declarative API](https://developer.chrome.com/docs/ai/webmcp/declarative-api),
[best practices](https://developer.chrome.com/docs/ai/webmcp/best-practices),
[secure tools](https://developer.chrome.com/docs/ai/webmcp/secure-tools),
[spec draft](https://webmachinelearning.github.io/webmcp/),
[explainer repo](https://github.com/webmachinelearning/webmcp),
[State of WebMCP, July 2026 (Spronta)](https://www.spronta.com/blog/state-of-webmcp-july-2026/),
[WebMCP in ChatGPT and Codex (isagentready)](https://isagentready.com/en/blog/webmcp-live-in-chatgpt-and-codex-what-changed-august-2026),
[migration to document.modelContext](https://webmcp-tool.com/webmcp/migration),
[MCP-B packages](https://github.com/WebMCP-org/npm-packages),
[Testing WebMCP tools from Claude Code (wmedia)](https://wmedia.es/en/tips/claude-code-test-webmcp-tools),
[Chrome DevTools for agents 1.0](https://developer.chrome.com/blog/devtools-for-agents-v1),
[Claude in Chrome WebMCP request](https://claudeissues.com/issue/76809-feature-webmcp-tool-discovery-in-claude-in-chrome-revisiting-30645-with-producti),
[CookUp, a WebMCP music app](https://devpost.com/software/cookup),
[awesome-webmcp](https://github.com/LeanMCP/awesome-webmcp).

Learning:
[Ableton Learning Synths](https://www.ableton.com/en/blog/learn-synthesis-in-your-browser/),
[Syntorial review (Producer Hive)](https://producerhive.com/?p=13321),
[SoundGym review (Sound On Sound)](https://www.soundonsound.com/reviews/soundgym),
[SoundGym EQ Playground](https://www.soundgym.co/playground/eq),
[The Signal State (CDM)](https://cdm.link/modular-synthesis-gets-reimagined-as-puzzle-game-with-the-signal-state/),
[Melodics vs Yousician](https://melodics.com/blog/melodics-vs-yousician),
[Math Academy: how it works](https://mathacademy.com/how-our-ai-works),
[FSRS resources](https://github.com/open-spaced-repetition/awesome-fsrs),
[AI tutoring outperforms active learning (Scientific Reports, 2025)](https://www.nature.com/articles/s41598-025-97652-6.pdf),
[Khanmigo design interview (Ed Week)](https://www.edweek.org/technology/opinion-can-an-ai-powered-tutor-produce-meaningful-results/2025/07),
[AI tutors need guardrails (Edutopia)](https://www.edutopia.org/article/ai-tutors-work-guardrails/),
[Gamification meta-analysis (Sailer & Homner)](https://link.springer.com/article/10.1007/s10648-019-09498-w),
[Synth parameter estimation overview (KAIST)](https://mac.kaist.ac.kr/synth_parameter_estimation/synth_parameter_estimation.html),
[SCRAPL, on spectral loss limits](https://arxiv.org/html/2602.11145v1).
