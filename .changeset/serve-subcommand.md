---
"mjml-tailwind": minor
---

Add `mjml-tailwind serve`: a long-lived process that compiles the Tailwind design once and answers newline-delimited JSON requests on stdin, so apps in other languages (such as .NET) can rewrite and render templates for about a millisecond each instead of starting the CLI per template. The protocol (ready line, request and response shapes, error codes and shutdown) is documented in the README's CLI section.
