# Engine PI, I4b step 10, part B: the cost pass

**Question.** What did part B of step 10 change in cost? In part B, a voice leaves buffers that hold only zeros out of its sums.

**Method.** Two trees, run in turn (A, B, B, A) on one Apple machine with 12 cores:

* **A**: a copy of the tree before part B.
* **B**: the tree with part B.

Both are commit `08a8ba8` plus the step's uncommitted changes. All times are for a block of 128 frames at 48 kHz. The scripts
ran on 2026-12-03. The one-minute load was 2.2 to 3.7 for the first runs, 2.4 to 4.4 for `walk.txt` and 1.7 to 4.0 for
`reruns.txt`. Each output file shows the load before and after every run.

## Results

| What was measured | A | B | Reading |
|---|---|---|---|
| Rest-state checks: five Low Light instruments with module uses, against the same plan without uses (`rest.txt`) | 2.37%, 1.61%, 2.21%, 1.19% | 1.18%, 0.66%, 0.87%, 0.88% | **Not settled**, see below |
| Walk of 128 voice copies, the shared reader on (`walk.txt`) | 415 to 439 µs | 319 to 341 µs | **Says nothing about the code**, see below |
| The same walk, the shared reader off | 387 to 418 µs | 379 to 426 µs | No change |
| One skipped node (`skip.txt`) | 2.70, 2.90 ns | 2.49, 2.49 ns | B a little lower. One A run was noisy |
| Voice pair: what the unread branch adds (`vp.txt`) | 11.2, 16.2 µs | 2.0, 6.8 µs | B lower. The size is uncertain: runs of one tree differ by 5 µs |
| Voice pair: what a local branch adds | 5.1, 5.7 µs | 4.3, 4.7 µs | **Not settled**: the rerun read A 6.1 and 10.2, B 10.1 and 8.3 |
| Heap of one flagship instrument, 32 voices of 4 lanes (`heap.txt`) | 10.69 MB | 10.12 MB | B 5.3% lower |
| Heap of eight Low Light instruments with uses (`useheap.txt`) | 9.02 MB | 8.20 MB | B 9.1% lower |
| Building those eight | 5.21, 5.25 ms | 4.73, 4.75 ms | B about 0.5 ms lower |
| What one flagship voice copy holds (`count.txt`) | 12 nodes, 10 switches | the same | No change |

`micro.txt` does not depend on the tree. It times three flag reads a node alone: 49.7 ns for 25 nodes.

**The rest-state checks are not settled.** In the stored runs B read lower (0.66% to 1.18% against 1.19% to 2.37%). The rerun
read A 0.65% and 0.88%, and B 2.04% and 0.71%. Step 9 read 2.26% and 2.04%. A and B overlap, so these runs do not say which one is
cheaper. What is safe to say: the checks read 0.65% to 2.37% on A and B together. Step 9 has only the two runs above.

**The walk: no difference shown between A and B. This page was wrong.** It said that B takes about 100 µs more with the shared reader on (A 344 and
354 µs, B 450 and 447 µs) and that no cause was found. The stored file did not record which folder each run used.

Rerun on 2026-12-03, with every folder recorded:

* **The walk's code is the same in all trees.** `dormancy.ts` is byte for byte equal in step 9, A and B.
* **The time is one of two values, about 340 or about 430 µs, and the same code can give either.** Part 2 of `walk.txt` runs two
  copies of each tree, one in a folder with a short name and one in a folder with a long name. The short names read 412 to 445 µs
  in all nine runs. The long names read 338 to 376 µs in eight runs of nine, and 420 in the other. An earlier round of the
  same copies, at a load of 4 to 6, was not stored: its long names read 336 to 438 µs and its short names 409 to 503. So the folder
  mostly decides, but not always, and only two names a tree were tried.
* **In their own folders** (part 1, six runs a tree): step 9 319 to 346 µs, A 415 to 439, B 319 to 341. A performance review the
  same day ran the same script and saw step 9 at 446 to 452, A at 339 to 349 and B at 336 to 371. Step 9 and A swapped places.

Copies under the same kind of name, three runs each, are within noise: short names A 413 to 442 and B 433 to 445 µs, long names
A 338 to 343 and B 339 to 376. So a difference of 100 µs here is no evidence for or against any tree. Why the same code has two speeds was not looked into.
The review suspected that the stored "B" run used the step 9 tree by mistake. The reruns neither confirm nor rule that out,
because the folder alone can make the same difference.

## Which stored files can be trusted

None of the first files recorded its folder. On 2026-12-03 the scripts ran again on step 9, A and B, with every folder
recorded (`reruns.txt`, `walk.txt`).

| File | Was the right folder used? |
|---|---|
| `heap.txt`, `useheap.txt` | **Yes.** The array buffers are equal in the stored and rerun A and B, and differ in step 9. The heap tells A from B: the reruns are within 22 kB of the stored figures, and A and B are about 570 kB apart (`heap.txt`) or 820 kB (`useheap.txt`) |
| `vp.txt` | **Fits.** B again reads about 10 µs under A for the unread branch, and step 9 reads like A. Timing cannot prove it |
| `skip.txt` | **Fits.** B again reads a little under A. The gap is small |
| `rest.txt` | **Cannot tell.** The rerun does not repeat its result |
| `count.txt`, `micro.txt` | Cannot tell, and it does not matter: the counts are equal in A and B, and `micro.ts` does not read the tree |
| `harness-tables.txt` | **Not checked** |
| `walk.txt` | Replaced |

## The harness tables

`harness-tables.txt` holds rows of `engine-cpu`, `engine-dormancy`, `engine-note-on` and `engine-build`, in four columns: A, B, B, A.
They ran on 2026-12-02 at a load of 1.5 to 2.7 (`harness-loads.txt`). There are no preset rows.

## Not stored

No run and no script exists for two statements. They are **estimated by the engineer, not stored**:

* what the switch state by offset would save;
* what the sink's copy costs.

Not stored either:

* the harness's raw JSON, and the script that ran the harness in turn;
* the reviews' walk runs: the performance review's figures above, and the correctness review's (A 341 µs, B 435 µs);
* the earlier round of the folder copies, at a load of 4 to 6. It was overwritten, and only its ranges are above.

## To run it again

`scripts/trees.sh` runs scripts on three trees and records each folder. One run: `scripts/run.sh scripts/<script>.ts <root of a tree> [arguments]`. The arguments used: `41` for `rest.ts`, `101` for `vp.ts`,
none for the others. The harness rows come from `MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/<file>.measure.test.ts`
in each tree, put side by side with `scripts/show.mjs`.
