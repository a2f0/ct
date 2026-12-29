# Dependency compatibility

## Runtime and package boundaries

Keep `.mise.toml`, `packageManager`, `.ruby-version`, workflow setup versions,
Biome's schema, and the resolved lockfiles consistent. CT has no minimum-release-age
exception list. Query the configured registries rather than substituting prereleases
for stable direct dependencies. Preserve each owner's transitive ranges; a recursive
Bun update refreshes permitted lock resolutions without adding blanket overrides.

`mise.lock` is committed beside `.mise.toml`; regenerate it with `mise lock` whenever
`.mise.toml` changes. Every workflow's `jdx/mise-action` `version` must read the
lockfile's format (format 4 needs mise 2026.11.1 or later), so move those pins before
the lock's format changes.

`@a2f0/ct-client` has no runtime dependencies. Runtime/toolchain changes still need
`bun run package:smoke` and clean consumers that install the packed tarball with
both npm and Bun. Check ESM exports, declarations, browser globals, inert imports,
explicit initialization, opt-out/GPC, and automation guards. Exercise older supported
consumer runtimes and declaration compilers as well as the new build runtime;
TypeScript compiler upgrades need packed-declaration checks with the previous
supported TypeScript lines, not just the compiler that emitted them; pass installed
compiler paths to `bun run package:smoke` as [scripts](../scripts/README.md) describes.
A new build runtime does not
itself justify a new SDK runtime floor. Run evidence and exact tested versions belong
in the PR, not this document.

Use CT-owned GEM/Bundler paths. When changing Ruby, a frozen install can reuse native
gems linked to the previous Ruby dylib; rebuild those extensions with `bundle pristine`
under the new Ruby before repeating the full failed gate. Do not reuse another
checkout's `GEM_HOME`, `GEM_PATH`, or Bundler configuration. Update dependency,
Ruby, and Bundler locks in separate Bundler operations, and select the stable Bundler
version explicitly. Keep frozen installation enabled outside those update operations.

The Gemfile pins `psych` to `~> 5.5, >= 5.5.4` for security. `rdoc` 8 no longer depends
on `psych`, so without this entry `Gemfile.lock` omits it and Fastlane and RuboCop load
the `5.3.1` copy built into Ruby 4.0.10, which is affected by
[GHSA-cc8r-2g8f-7gh9](https://github.com/ruby/psych/security/advisories/GHSA-cc8r-2g8f-7gh9),
[GHSA-g66p-mmhj-j648](https://github.com/ruby/psych/security/advisories/GHSA-g66p-mmhj-j648),
and
[GHSA-jq8v-72r3-49jr](https://github.com/ruby/psych/security/advisories/GHSA-jq8v-72r3-49jr).
The range states the first fixed version (`5.5.4`), and `Gemfile.lock` fixes the exact
installed release. Remove the entry once the pinned Ruby bundles `psych` 5.5.4 or newer.

The Gemfile holds `rexml` at 3.4.4. Later releases return nil from the formatter call
whose result CFPropertyList 3.0.8 uses, so writing a property list fails.
CFPropertyList 3.0.9 needs Ruby older than 3.2, and `xcodeproj` does not allow 4.x.
Remove the pin once `xcodeproj` allows a
[CFPropertyList release](https://github.com/ckruse/CFPropertyList/releases) that works
with newer `rexml`; `fastlane/test/readiness.test.ts` fails while it does not. Until
then, check `rexml` 3.4.4 for advisories on every upgrade.

Fastlane runs keychain commands through the `security` gem, not its shell helper. Tests
that call the signing keychain lanes must stub `Security::Command.run` and refuse every
other way Ruby starts a process, or they change the default keychain of the machine that
runs them. Before raising Fastlane, run such a test on the current version first.

## Native owners

Capacitor's core, CLI, Android, and iOS packages move together. Compare the installed
CLI templates and the [Capacitor 9 migration requirements](https://capacitorjs.com/docs/updating/9-0)
before changing Gradle, Android Gradle Plugin, AndroidX, Cordova, Java, SDK levels,
or deployment targets. These are a compatibility group, not independent latest-version
pins. Capacitor 9 needs Node 24, Xcode 27, and Android SDK 37. Release builds run R8, so
test a release build after changing native code or dependencies. Test its password prompt
on Android 13 or earlier too, where Credential Manager loads its provider by reflection.
CT-owned Credential Manager dependencies must also remain compatible with
the declared Android minimum SDK and native credentials plugin.

`bun run mobile:sync` regenerates `CapApp-SPM/Package.swift`; commit it, then verify a
second sync produces no drift. It also links the installed `@capacitor/ios` into the
ignored `CapApp-SPM/symlinks` and rewrites the `Package.swift` of each installed plugin,
so sync again after reinstalling packages. The link leads into `node_modules`, where a
formatter would edit Capacitor's own files, so `biome.json` excludes it.
Read the [Capacitor release notes](https://github.com/ionic-team/capacitor/releases)
before upgrading. Build iOS Simulator and Android artifacts sequentially on
space-constrained hosts. Test an explicitly owned device, with only one Maestro
run on the machine. An unsigned or ad-hoc simulator build is not an App Store
signing/readiness result; release signing and store actions require separate scope.

## Cloudflare and authentication

Read [operations](operations.md) for the authoritative Worker/D1 inspection and
Better Auth schema procedure. Keep API/admin auth versions aligned, and compare
[upstream schema changes](https://github.com/better-auth/better-auth/releases)
against that procedure before inferring a migration. Preserve authenticated admin
routes, public collector behavior, privacy/opt-outs/GPC, and read-only production
inspection. In particular, `wrangler d1 migrations list --remote` may initialize
a missing table; use read-only SQL against existing metadata instead.

Run the actual build previews and isolated browser suite; a version query or install
alone is not infrastructure compatibility evidence. Keep `compatibility_date` fixed
unless deliberately testing changed Workers behavior against the
[compatibility-date policy](https://developers.cloudflare.com/workers/configuration/compatibility-dates/).
Do not deploy Workers or apply remote migrations as part of a dependency refresh.

## Audit constraints

Audit the baseline and candidate locks against the same registry/advisory sources.
`bun audit` does not read `Gemfile.lock`, so audit `packages/app-capacitor/Gemfile.lock`
and Ruby's built-in default gems (any gem omitted from the lock loads Ruby's built-in
copy) against the [Ruby advisory database](https://github.com/rubysec/ruby-advisory-db).
Report remaining advisory IDs, owning direct dependency paths, exposure, and the
revisit condition. A clean Ruby or npm audit is not coverage of native Maven/Swift
artifacts, store signing, or deployment state.

`web-ext` pins `addons-linter`, whose `cheerio` 1.x holds vulnerable `parse5`
([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)), `domutils`
([GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf),
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr)), and `css-what`
([GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4)) versions.
`web-ext` also depends directly on `multimatch`, which holds `minimatch` 10
([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)). The fixes are
new majors outside those ranges. Verify that exposure stays confined to development-only
extension linting of this repository's own files. Do not suppress the findings or force
incompatible transitive majors. Revisit on a
[web-ext release](https://github.com/mozilla/web-ext/releases) that adopts patched
owners/ranges, and rerun extension lint/build/tests and the full audit.

## Managed assets and publishing

Agent-tool owns `.agents`, `.claude`, permission rules, and their manifests,
including the `app-store-readiness` skill (`skills.profiles` in
`agent-tool.json` selects which managed skills are installed); regenerate them
with `bun run agents:sync`, never patch their contents or reformat them with
Biome's Markdown formatter.

Only the client package is version-prepared. The normal publish workflow triggers
on its manifest change and is gated by `NPM_TRUSTED_PUBLISHING`; check that gate
before expecting publication. Preserve the named, zipped package-artifact handoff
when upgrading [upload-artifact](https://github.com/actions/upload-artifact) and
[download-artifact](https://github.com/actions/download-artifact). After merge,
verify the exact workflow head, artifact, registry version, and tarball rather than
running a manual publish or treating a successful merge as a release. Merges do
not deploy the Workers or upload native stores.
