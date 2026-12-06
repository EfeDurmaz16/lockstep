<!-- lockstep fixture
site: docs.perplexity.ai (Mintlify)
url: https://docs.perplexity.ai/getting-started/quickstart.md
recorded: 2026-12-01
license: excerpt of Perplexity's public documentation, copyright Perplexity. Trimmed to at most 60 lines of vendor text for Lockstep's adapter tests; not for redistribution.
trim: markdown twin; first 12 of 31 fences (most inside block quotes) kept with headings, each fence body cut to its first line
-->
> ## Documentation Index
# Quickstart
## Generating an API Key
## Overview
## Available APIs
## Choosing the Right API
## Installation
```bash Python theme={null}
pip install openai
```
```bash Typescript theme={null}
npm install openai
```
```bash Python theme={null}
pip install perplexityai
```
```bash Typescript theme={null}
npm install @perplexity-ai/perplexity_ai
```
## Authentication
> ```bash theme={null}
> export PERPLEXITY_API_KEY="your_api_key_here"
> ```
> ```powershell theme={null}
> setx PERPLEXITY_API_KEY "your_api_key_here"
> ```
> ```bash theme={null}
> test -n "$PERPLEXITY_API_KEY" && echo "PERPLEXITY_API_KEY is set" || echo "PERPLEXITY_API_KEY is not set"
> ```
> ```powershell theme={null}
> if ($env:PERPLEXITY_API_KEY) { "PERPLEXITY_API_KEY is set" } else { "PERPLEXITY_API_KEY is not set" }
> ```
## Making Your First API Call
> ```python Python theme={null}
> from openai import OpenAI
> ```
> ```typescript Typescript theme={null}
> import OpenAI from 'openai';
> ```
> ```bash cURL theme={null}
> curl -X POST 'https://api.perplexity.ai/orchestrator/v1/chat/completions' \
> ```
> > ```json theme={null}
> > {
> > ```
