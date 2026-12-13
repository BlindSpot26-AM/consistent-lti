# Writing Fingerprint

Writing Fingerprint is a Canvas LTI 1.3 hackathon project that compares a student's new essay with their earlier writing. An instructor can manage the course roster in the LTI settings screen. When a Canvas assignment has the Writing Fingerprint Document Processor attached, a submission is embedded locally, compared with that student's saved writing history, and returned to SpeedGrader as an estimated authorship match. The report includes a calibrated percentage and a plain-language interpretation. A student's first eligible submission becomes a baseline and has no match percentage.

The percentage is a model estimate under an assumed 50% same-author prior. It is not proof of who wrote a document and should not be used alone for an academic misconduct decision. This project is a demo, not a validated disciplinary system.

## For judges: run the standalone Mac demo

The downloadable **Writing-Fingerprint-Mac-Apple-Silicon.zip** is the quickest way to try the model. It runs on an Apple Silicon Mac (M1 or newer) without Canvas, Docker, Supabase, or a Python installation. **Get the ZIP from the hackathon submission attachment.** GitHub contains the source and build script, but not the compiled ZIP or model weights because the download is about 722 MiB.

1. Download and unzip `Writing-Fingerprint-Mac-Apple-Silicon.zip`. The extracted folder needs about 1.3 GB of free space.
2. Open the `Writing Fingerprint` folder and double-click `START.command`. Keep the Terminal window open while using the demo. macOS may ask you to confirm opening a downloaded, unnotarized program.
3. Wait for the local page to open in your browser. The first launch can take around a minute. If the browser does not open automatically, use the `http://127.0.0.1:.../` address printed in Terminal.
4. Paste **1 to 10 past writing samples by the same person** and **one new sample**. Each sample needs at least **80 words** and can contain at most **16,000 characters**. Click **Compare writing**.
5. Read the estimated authorship match percentage and its short interpretation. Close the Terminal window or press **Control-C** there to stop the app.

The text is processed on the judge's Mac and is not uploaded or saved by this demo. Please use fictional or non-sensitive writing samples. The percentage assumes a 50% same-author prior; it is a style estimate, not proof of authorship. The source for this local demo is in [`SBERT fine-tuned/local_demo/`](SBERT%20fine-tuned/local_demo/).

## How it works

1. An instructor launches the tool from a Canvas course. The server uses the LTI Names and Roles Provisioning (NRP) service to load active learners into Supabase and marks the course onboarded. Later launches refresh the roster when NRP is available; an already onboarded course can use its stored roster if refresh fails.
2. The instructor's course screen reads that course's Supabase roster. They can add students by LTI user ID, edit names, remove students, and restore them. Removal preserves past submissions and profiles and prevents new scoring for that student while removed.
3. A signed Canvas submission notice identifies the course, student, assignment, submission, and document. The Document Processor accepts Canvas text entries, TXT, text-based PDF, and DOCX, with a 5 MB file limit, 16,000 extracted-character limit, and an 80-word minimum.
4. The local Python inference service turns the essay into a 768-dimensional vector. The Node server retrieves the student's prior vectors from Supabase, excludes the current assignment, and averages the highest 20 cosine similarities to prior essays.
5. The calibrated score is saved with the submission embedding. Student profiles in Supabase hold a normalized centroid and the individual essay vectors. The original essay text is not stored in Supabase. A report summary is saved in the LTI server's PostgreSQL database and posted to Canvas SpeedGrader. **View Report** opens the full report through a signed LTI launch.

The app has three parts: `lti-server/` (Node, `ltijs`, Canvas services, Supabase, and report delivery), `ui-client/` (Next.js instructor settings and review UI), and `SBERT fine-tuned/` (training scripts, saved models, metrics, and the local inference service). Docker Compose runs the Node server, UI, and its PostgreSQL database; the Python model service runs on the host at port 4010.

## Model development

The starting point was [AnnaWegmann/Style-Embedding](https://huggingface.co/AnnaWegmann/Style-Embedding), a Sentence Transformers style encoder that produces 768-dimensional embeddings. The local base snapshot is pinned to revision `d7d0f5ca829316a8f5695e49dfce80b86db5e76c`. All project fine-tuning and evaluation used the local writing archive with student-disjoint train, validation, and test splits. The preparation script excluded essays under 80 words, removed exact duplicate chunks, and made cross-essay positive pairs from the same writer. The source archive contains 997 essays; the v2 essay-history evaluation had 224 training, 28 validation, and 24 test writers with enough usable essays for that task. See [`AGENT_SPEC.md`](SBERT%20fine-tuned/AGENT_SPEC.md) and [`summary.json`](SBERT%20fine-tuned/ies-writing-archive-data/summary.json).

### v1: chunk-pair fine-tuning

[`train.py`](SBERT%20fine-tuned/train.py) fine-tuned the base encoder on positive pairs of chunks from different essays by the same writer. Multiple Negatives Ranking Loss used other writers in the batch as negatives. Training ran for three epochs on Apple Silicon MPS with BF16, a 256-token input limit, batch size 8, gradient accumulation 4, and learning rate `2e-5`. The checkpoint with the highest validation ROC-AUC became `models/academic-style-v1`. Its original validation chunk cutoff was **0.4433**.

### v2: train and score whole essays

The application compares whole submissions, so [`train_v2.py`](SBERT%20fine-tuned/train_v2.py) continued training from v1 using the essay representation used at inference: encode chunks, L2-normalize each chunk, average them, and L2-normalize the resulting essay vector. The training objective compared essays by the same writer against different-writer essays; half the sampled negatives were close in topic. It updated the encoder's last block and selected the checkpoint at step 70 using validation performance under the same genuine-essay flag budget as v1. The saved model is `models/academic-style-v2`. At inference, an essay is compared with up to 20 highest-scoring prior essays from the claimed writer. The v2 validation cutoff for that score was **0.4396**. The application reports a probability rather than displaying a threshold decision.

### Calibrated v2: turn a score into a percentage

[`calibrate_v2.py`](SBERT%20fine-tuned/calibrate_v2.py) fitted a logistic mapping from v2 essay-to-history cosine scores to same-author probabilities using the student-disjoint validation split. Class weights give same-author and different-author cases equal total weight, representing a **50% same-author prior**. The fit is saved in `models/academic-style-v2/probability_calibration.json` and used by the local inference service and report. Calibration changes the meaning of the displayed number; because it is a monotonic mapping, it does not improve ROC-AUC or change which examples rank above others. Real-world probabilities depend on the actual prior and on whether new essays resemble the evaluation data.

## Held-out results

The test below uses essay embeddings compared with a claimed writer's history. Different-author cases are simulated by comparing an authentic essay with other writers' histories; they are not observed cases of unoriginal work. There were **59 same-author** and **1,357 different-author** comparisons in the held-out test set. A *false alarm* means an authentic essay was flagged as a mismatch; a *miss* means a different-author comparison passed. Each displayed rate uses that model's validation-selected operating point, with v1 using its original `0.4433` cutoff and v2 selected under v1's validation false-alarm budget.

| Model | Test ROC-AUC | Test equal-error rate | False alarms | Different-author misses |
| --- | ---: | ---: | ---: | ---: |
| Unmodified Style-Embedding base | 0.684 | 34.5% | 30.5% | 38.4% |
| v1, with whole-essay averaging | 0.947 | 12.8% | 1.7% | 32.0% |
| v2, with whole-essay training and averaging | **0.949** | 13.6% | **1.7%** | **26.9%** |

In this test, v2 raised ROC-AUC by **0.266** over the unmodified base model. Compared with v1 at the displayed operating points, v2 kept the same observed false-alarm rate (1 of 59 genuine essays) and reduced different-author misses from **434/1,357 to 365/1,357**, a **5.1 percentage point** drop. The equal-error rate did not improve from v1 to v2; the practical gain is at the chosen low-false-alarm operating point. The detailed results are in [`pooled_model_comparison.json`](docs/evaluation/pooled_model_comparison.json) and [`v2_training_report.json`](docs/evaluation/v2_training_report.json). Earlier chunk-pair results are in [`final_report.json`](docs/evaluation/final_report.json); they use a different scoring unit and should not be compared directly with this table.

On the same held-out essay-history comparisons, calibration reduced the class-balanced Brier score from **0.1036** when raw cosine was treated as a probability to **0.0966**. Log loss fell from **0.3427 to 0.3199**. ROC-AUC remained **0.949** before and after calibration. See [`v2_probability_calibration.json`](docs/evaluation/v2_probability_calibration.json). These results are from one local dataset and split; the displayed percentages have not been validated as probabilities for a real school population.

## Run the Canvas integration locally

### Requirements

- Docker and Docker Compose for the UI, LTI server, and PostgreSQL
- Python 3.12 and the locked environment in `SBERT fine-tuned/.venv` for local inference
- The saved `models/academic-style-v2` model and its probability calibration file
- A Canvas instance with an LTI 1.3 developer key, Document Processor support, and a route to the tool's gateway at port 3000
- Supabase project with the `courses`, `students`, `submissions`, and `student_profiles` tables used by the server

From the repository root, create `lti-server/.env` from `lti-server/.env.example` and make the root `.env` point to it (the current local setup uses a symlink). Set `LTI_KEY`, `UI_URL`, `SERVER_URL`, `LMS_ISSUER_URL`, `LMS_CLIENT_ID`, `LMS_AUTH_URL`, `LMS_TOKEN_URL`, `LMS_KEYSET_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. Set `INFERENCE_TOKEN` to the same secret held in `SBERT fine-tuned/.inference-token`. Keep the Supabase secret and inference token out of source control. `UI_URL` and `SERVER_URL` must be the Canvas-reachable gateway URL. For local Canvas Docker, the gateway is typically `http://canvas.docker:3000`; for a remote LMS, use a public HTTPS gateway.

Start inference in one terminal:

```bash
cd "SBERT fine-tuned"
.venv/bin/python inference_service.py
```

Start the app from the repository root in another terminal:

```bash
docker compose up -d --build
```

The UI is on host port 3000, the LTI server on host port 4000, and PostgreSQL on host port 5435. Docker reaches host inference through `host.docker.internal:4010`. Keep the inference process running while Canvas submissions are processed.

### Canvas setup and demo flow

Configure the LTI key with `/lti/login` as the login URL, `/lti/launch` as the redirect URI, and `/lti/keys` as the keyset URL on the gateway. Enable the course navigation and `ActivityAssetProcessor` placements. The latter uses an `LtiDeepLinkingRequest` to `/lti/launch`. Grant the Document Processor scopes `noticehandlers`, `asset.readonly`, and `report` under `https://purl.imsglobal.org/spec/lti/scope/`. Enable **Can retrieve user data associated with the context the tool is installed in** for NRP, and include `canvas_course_id=$Canvas.course.id` as a custom field.

Launch the course tool as an instructor to see the Supabase-backed roster. Add a Canvas text-entry or file-upload assignment, select **Add Document Processing App**, attach **Writing Fingerprint**, and save. Submit at least two eligible essays for the same student on different assignments: the first creates a baseline; the next produces an estimated authorship match in SpeedGrader. Open **View Report** for the percentage, interpretation, number of prior samples, and model caveat. Existing submissions are not backfilled automatically.

The Document Processor verifies signed Canvas notices and only fetches assets from permitted Canvas service origins. If Canvas reaches its notice or asset service at a different origin from its registered OAuth endpoints, configure `CANVAS_LTI_SERVICE_ORIGIN`, `CANVAS_ASSET_STORAGE_ORIGIN`, and, if needed, `DOCUMENT_PROCESSOR_NOTICE_URL`. The local Docker-specific host mapping is in `docker-compose.override.yml`.

## Repository map

- `lti-server/src/backend.js`: Supabase course, roster, submission, and profile operations
- `lti-server/src/documentProcessor.js`: Canvas notice verification, document extraction, and report delivery
- `ui-client/app/app/page.tsx`: instructor roster settings and the authenticated review view
- `SBERT fine-tuned/prepare_data.py`, `train.py`, `train_v2.py`, `calibrate_v2.py`: local data and model pipeline
- `SBERT fine-tuned/inference_service.py`: authenticated host-side embedding service
- `SBERT fine-tuned/metrics/`: saved evaluations; aggregate results only

The published `docs/evaluation/` files contain aggregate metrics only. Model weights and the local training metrics directory are not committed. The training archive contains student writing and is local project data. Do not publish raw essays, student identifiers, Supabase keys, or stored embeddings with a demo or model release.

## License

The application code is covered by [MIT](LICENSE). The local writing archive has separate source terms; consult its accompanying README before redistributing it.
