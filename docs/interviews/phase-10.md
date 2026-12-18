# Phase 10 interview summary: AI features

I wrote the contract and the pass criteria before running any model: three features (semantic search, resume-to-job match score, match explanation), a fallback for each, and a labelled set with a threshold fixed up front. The set is synthetic, built from templates over 14 role families with deliberately different wording on the job and resume sides. I say so whenever I quote a number.

Everything is local. Ollama serves `nomic-embed-text` for embeddings and a small Qwen model for explanations; vectors live in pgvector with an HNSW index. The score comes from embeddings only. The language model writes display text, sees resumes and listings as delimited untrusted data, and has no tools and no write path.

Results, with the caveats attached: the Phase 5 hashed vectors scored 0.31 precision at 10, the real embeddings 0.86, so the stand-in was nearly useless. But plain BM25 also scored 0.86 on resumes, because my data shares words. Embeddings pulled ahead only where meaning mattered: short queries (MRR 0.91 against 0.79) and a paraphrase-only stress set (0.82 against 0.68). Fusing keywords with vectors helped one set and hurt another, so the hybrid default is not supported by my data. At 20,000 vectors, HNSW answered in 3.6 ms at the median with 0.987 recall against an exact scan that took 407 ms.

Safety: injected instructions moved the score by under 0.02 and the model did not obey them. Keyword stuffing, an unrelated resume with the listing text pasted in, beat genuine matches in 4 of 4 cases. I added a verbatim-copy flag that catches it and flags honest resumes 0 of 4 times, but it does not catch paraphrased stuffing.

Cost: about $0.0000016 per match at a published embedding price, so at this scale local inference saves nothing; the reasons to run local are privacy and a zero-account lab.

Not done: Kafka-driven indexing, wiring into the web app, CI evaluation, and real labelled data.
