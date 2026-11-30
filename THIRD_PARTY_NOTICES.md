# Third-party notices

mjml-tailwind's conformity tests (`test/conformity/`) port test cases from the projects below, and its
CSS lowering follows the same steps as their Tailwind pipelines. No code from them ships in the
package. Both are MIT-licensed; their notices follow.

## React Email

From [resend/react-email](https://github.com/resend/react-email) at commit
`e1c0044ade09030902730f4bc504ad755fc68ad9`. Test cases ported from:

- `packages/react-email/src/components/tailwind/utils/css/resolve-all-css-variables.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/resolve-calc-expressions.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/downlevel-for-email-clients.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/sanitize-declarations.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/sanitize-non-inlinable-rules.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/make-inline-styles-for.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/extract-rules-per-class.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/strip-empty-tailwind-vars.spec.ts`
- `packages/react-email/src/components/tailwind/utils/css/separate-adjacent-closing-braces.spec.ts`
- `packages/react-email/src/components/tailwind/utils/compatibility/sanitize-class-name.spec.ts`
- `packages/react-email/src/components/tailwind/utils/compatibility/escape-class-name.spec.ts`

The class list of the differential test (`test/conformity/classes.ts`) includes the classes used in
`packages/react-email/src/components/tailwind/tailwind.spec.tsx` and `inline-styles.spec.ts`, and
the test runs the published `react-email` package as its reference.

```
Copyright 2024 Plus Five Five, Inc

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Maizzle

From [maizzle/framework](https://github.com/maizzle/framework) at commit
`b7f338ca7a7e4cf89a3056363d809f6fc71682bc`. Test cases ported from:

- `src/tests/plugins/resolveProps.test.ts`
- `src/tests/plugins/quoteFontFamilies.test.ts`
- `src/tests/plugins/pruneVars.test.ts`
- `src/tests/transformers/tailwindcss.test.ts`
- `src/tests/transformers/shorthandCss.test.ts`
- `src/tests/transformers/sixHex.test.ts`

```
The MIT License (MIT)

Copyright (c) Cosmin Popovici

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
