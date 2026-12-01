# Changesets

This folder holds changesets: files describing changes that are waiting to be released. Each one
becomes an entry in `CHANGELOG.md` and decides how the version moves.

Add one with [changerig](https://rigsmith.dev/changerig/) in the pull request that makes the change:

```sh
npx @rigsmith/changerig add -t fix -p mjml-tailwind -m "Keep markers inside quoted attributes"
```

`-t` is the kind of change (`fix` for a patch, `feat` for a minor release, `feat!` for a breaking
one), `-p` the package it's in (`mjml-tailwind`, or `MjmlTailwind` for the .NET client), and `-m`
the changelog text. The npm and NuGet packages are a fixed group, so they always release together
at one version. Run `npx @rigsmith/changerig add` with no flags to be asked
instead, and `npx @rigsmith/changerig status --verbose` to see the pending release.

Releasing is automatic from here: see "Releasing" in the README.
