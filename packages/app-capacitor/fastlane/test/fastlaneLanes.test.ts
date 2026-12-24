import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { requireRubyBundle } from "./support/requireRubyBundle";

const packageRoot = resolve(import.meta.dir, "../..");
const scratch = await mkdtemp(join(tmpdir(), "ct-fastlane-lanes-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

// Release options the lanes read from the environment, by prefix because some
// names are built at run time; the caller's values must not change results.
const releaseOptionPrefixes =
  /^(ANDROID|APP_STORE|APPLE|GOOGLE_PLAY|IOS|MATCH|SKIP|SUPPLY|TESTFLIGHT)_/;
const releaseOptionNames = ["DEVELOPMENT_TEAM", "FASTLANE_TEAM_ID", "TEAM_ID"];
const callerEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !releaseOptionPrefixes.test(name) && !releaseOptionNames.includes(name),
  ),
);

/**
 * Loads the real Fastfile, runs `body` against it as `fastfile`, and returns
 * the JSON the body prints last. Secrets resolve to the scratch folder.
 */
async function runLanes(body: string, env: Record<string, string> = {}) {
  await requireRubyBundle();
  const script = [
    'require "json"',
    'require "fastlane"',
    "Fastlane.load_actions",
    'fastfile = Fastlane::FastFile.new("fastlane/Fastfile")',
    body,
  ].join("\n");
  const child = Bun.spawn(["bundle", "exec", "ruby", "-e", script], {
    cwd: packageRoot,
    env: {
      ...callerEnvironment,
      FASTLANE_OPT_OUT_USAGE: "1",
      FASTLANE_SKIP_UPDATE_CHECK: "1",
      NATIVE_RELEASE_SECRETS_DIR: scratch,
      NATIVE_RELEASE_TIER: "production",
      ...env,
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(exitCode, stderr).toBe(0);
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "null");
}

test("Play version codes count bundles uploaded outside any track", async () => {
  const jsonKey = join(scratch, "play.json");
  await Bun.write(jsonKey, "{}");
  const result = await runLanes(
    `
calls = []
client = Object.new
client.define_singleton_method(:begin_edit) { |package_name:| calls << "begin:#{package_name}" }
client.define_singleton_method(:aab_version_codes) { [3, 9] }
client.define_singleton_method(:apks_version_codes) { [] }
client.define_singleton_method(:abort_current_edit) { calls << "abort" }
fastfile.define_singleton_method(:google_play_supply_client) { client }
fastfile.define_singleton_method(:google_play_version_codes_by_track) do |tracks|
  tracks.to_h { |track| [track, track == "internal" ? ["4"] : []] }
end
latest = fastfile.send(:latest_google_play_build_number, %w[internal production])
next_build = fastfile.send(:next_android_release_build_number, { next_google_play: true })
puts JSON.generate(latest: latest, next: next_build[:build_number], calls: calls)
`,
    { GOOGLE_PLAY_JSON_KEY_FILE: jsonKey },
  );
  expect(result).toEqual({
    latest: [{ internal: ["4"], production: [] }, 9],
    next: 10,
    calls: ["begin:net.a2f0.ct", "abort", "begin:net.a2f0.ct", "abort"],
  });
});

test("the signing keychain's cleanup restores the caller's default keychain", async () => {
  const result = await runLanes(`
# The keychain lanes change the default keychain of the machine that runs them,
# so refuse every way Ruby starts a process before calling them.
refuse = ->(*command, **) { raise "unexpected process: #{command.inspect}" }
require "pty"
Kernel.module_eval do
  %i[\` exec fork spawn system].each { |name| define_method(name) { |*command, **| refuse.call(*command) } }
end
[[Kernel, %i[\` exec fork spawn system]], [Process, %i[exec fork spawn]], [IO, %i[popen]], [PTY, %i[getpty spawn]]].each do |owner, names|
  names.each { |name| owner.define_singleton_method(name) { |*command, **| refuse.call(*command) } }
end
Fastlane::Actions.define_singleton_method(:sh_control_output) { |*command, **| refuse.call(*command) }
# Fastlane runs security through Security::Command.run. Answer only the commands
# that creating, restoring, and deleting a keychain need.
commands = []
login_path = "/Users/me/Library/Keychains/My Login.keychain-db"
login = "    \\"#{login_path}\\"\\n"
fail_restore = false
ok = Struct.new(:success?, :exitstatus).new(true, 0)
failed = Struct.new(:success?, :exitstatus).new(false, 1)
Security::Command.define_singleton_method(:run) do |*command, stdin: nil|
  commands << command
  subcommand = command[1] == "-i" ? stdin.to_s[/\\A"([^"]*)"/, 1] : command[1]
  expected = %w[create-keychain default-keychain delete-keychain list-keychains set-keychain-settings unlock-keychain]
  refuse.call(*command) unless command[0] == "security" && expected.include?(subcommand)
  stdout = [%w[security default-keychain], %w[security list-keychains -d user]].include?(command) ? login : ""
  restoring = subcommand == "default-keychain" && command.include?("-s")
  Security::Command::Result.new(stdout, "", fail_restore && restoring ? failed : ok)
end
FastlaneCore::Helper.define_singleton_method(:keychain_path) { |name| "/tmp/#{name}-db" }
restored = [true, false].map do |exists|
  commands.clear
  fastfile.define_singleton_method(:ios_signing_keychain_exists?) { |_name| exists }
  fastfile.send(:create_ios_signing_keychain, "ct-test", "secret")
  fastfile.send(:cleanup_ios_signing_keychain, "ct-test")
  commands.select { |command| command[0..1] == %w[security default-keychain] && command.include?("-s") }
end
fail_restore = true
restore_error = begin
  fastfile.send(:cleanup_ios_signing_keychain, "ct-test")
  nil
rescue FastlaneCore::Interface::FastlaneError => e
  e.message
end
puts JSON.generate(restored: restored, restoreError: restore_error)
`);
  const loginPath = "/Users/me/Library/Keychains/My Login.keychain-db";
  for (const commands of result.restored) {
    expect(commands.at(0).at(-1)).toContain("ct-test");
    expect(commands.at(-1)).toEqual([
      "security",
      "default-keychain",
      "-d",
      "user",
      "-s",
      loginPath,
    ]);
  }
  expect(result.restoreError).toBe(
    `Could not restore '${loginPath}' as the default keychain`,
  );
});

test("external TestFlight distribution waits for build processing", async () => {
  const result = await runLanes(`
skip = ->(options) { fastfile.send(:testflight_skip_waiting_for_build_processing?, options) }
puts JSON.generate([
  skip.call({}),
  skip.call({ distribute_external: true }),
  skip.call({ distribute_external: true, skip_waiting_for_build_processing: true })
])
`);
  expect(result).toEqual([true, false, true]);
});

test("release lanes accept only a bundled config for the store app", async () => {
  const configs = {
    bundled: {
      appId: "net.a2f0.ct",
      server: { iosScheme: "capacitor" },
    },
    template: { appId: "com.getcapacitor.myapp" },
    liveReload: {
      appId: "net.a2f0.ct",
      server: { url: "http://192.168.1.20:5173" },
    },
  };
  for (const [name, config] of Object.entries(configs)) {
    await Bun.write(join(scratch, `${name}.json`), JSON.stringify(config));
  }
  const result = await runLanes(`
results = %w[bundled template liveReload missing].to_h do |name|
  path = File.join(${JSON.stringify(scratch)}, "#{name}.json")
  fastfile.send(:ensure_bundled_release_capacitor_config!, path, "Android", "bun run cap:sync android")
  [name, "accepted"]
rescue FastlaneCore::Interface::FastlaneError => e
  [name, e.message]
end
puts JSON.generate(results)
`);
  expect(result).toEqual({
    bundled: "accepted",
    template: `Release Android builds must be fully bundled, but capacitor.config.json sets appId="com.getcapacitor.myapp" instead of "net.a2f0.ct". Run \`bun run cap:sync android\` first.`,
    liveReload:
      "Release Android builds must be fully bundled, but capacitor.config.json sets server.url=http://192.168.1.20:5173 (usually a leftover live-reload URL). Run `bun run cap:sync android` first.",
    missing: expect.stringContaining(
      `Could not load ${join(scratch, "missing.json")}`,
    ),
  });
});

test("release build numbers default to the PR merged last on the release date", async () => {
  const result = await runLanes(
    `
prs = [
  { number: 150, mergedAt: "2026-10-20T23:30:00Z", title: "older" },
  { number: 152, mergedAt: "2026-10-21T09:00:00Z", title: "morning" },
  { number: 153, mergedAt: "2026-10-21T17:00:00Z", title: "afternoon" },
  { number: 154, mergedAt: "2026-10-22T08:00:00Z", title: "next day" }
]
git_log = "1792569600\\u0000feat: one (#140)\\n1792605600\\u0000chore: no PR\\n1792591200\\u0000fix: two (#141)\\n"
commands = []
gh = { ok: true }
fastfile.define_singleton_method(:release_command_available?) { |_command| true }
fastfile.define_singleton_method(:release_command_output) do |*command|
  commands << command.first
  next [JSON.generate(prs), gh[:ok]] if command.first == "gh"

  # Like git log --since/--until, only the release date's commits come back.
  [command.include?("--since=2026-10-21 00:00") ? git_log : "", true]
end
resolve = lambda do |options, env_prefix = "ANDROID"|
  fastfile.send(:merged_release_pr_number, options, env_prefix)
rescue FastlaneCore::Interface::FastlaneError => e
  "error: #{e.message}"
end
results = {
  github: resolve.call({ merged_date: "2026-10-21" }),
  explicit: resolve.call({ merged_pr_number: "77", merged_date: "2026-10-21" }),
  env: (ENV["IOS_RELEASE_PR_NUMBER"] = "88"; resolve.call({}, "IOS")),
  invalid: resolve.call({ merged_pr_number: "0" }),
  badDate: resolve.call({ merged_date: "21/10/2026" }),
  noMatch: resolve.call({ merged_date: "2026-11-01" })
}
commands.clear
gh[:ok] = false
results[:gitFallback] = resolve.call({ merged_date: "2026-10-21" })
results[:fallbackCommands] = commands.dup
puts JSON.generate(results)
`,
    { TZ: "UTC" },
  );
  expect(result).toEqual({
    github: 153,
    explicit: 77,
    env: 88,
    invalid: "error: Merged release PR number must be positive.",
    badDate:
      "error: ANDROID_RELEASE_MERGED_DATE must be YYYY-MM-DD: 21/10/2026",
    noMatch:
      "error: Could not find a PR merged on 2026-11-01. Set ANDROID_RELEASE_PR_NUMBER or pass merged_pr_number:<number>.",
    // The squash subjects carry the PR number; the latest such commit wins.
    gitFallback: 141,
    fallbackCommands: ["gh", "git"],
  });
});

test("Android release lanes choose build numbers and Play upload options", async () => {
  const jsonKey = join(scratch, "play-upload.json");
  await Bun.write(jsonKey, "{}");
  await Bun.write(join(scratch, "ct-upload.keystore"), "");
  const result = await runLanes(
    `
fastfile.define_singleton_method(:merged_release_pr_number) { |_options, _prefix| 153 }
play = { latest: 4 }
fastfile.define_singleton_method(:latest_google_play_build_number) { |tracks| [{}, play[:latest]] }
number = lambda do |options|
  fastfile.send(:next_android_release_build_number, options)[:build_number]
rescue FastlaneCore::Interface::FastlaneError => e
  "error: #{e.message}"
end
numbers = {
  merged: number.call({}),
  next: number.call({ next_google_play: true }),
  explicit: number.call({ build_number: "9" }),
  gradleEnvironment: (ENV["ANDROID_VERSION_CODE"] = "11"; number.call({})),
  conflict: number.call({ build_number: "9", next_google_play: true }),
  aheadOfMerged: (ENV.delete("ANDROID_VERSION_CODE"); play[:latest] = 300; number.call({}))
}
aab = Fastlane::FastFile.const_get(:RELEASE_AAB_PATH)
assets = { assets: [aab, "/tmp/mapping.txt"] }
upload = fastfile.send(:upload_android_play_release_options, {}, assets)
override = fastfile.send(
  :upload_android_play_release_options,
  { track: "alpha", release_status: "draft", validate_only: true },
  { assets: [aab] }
)
signing = begin
  fastfile.send(:require_android_release_signing!)
  "ok"
rescue FastlaneCore::Interface::FastlaneError => e
  e.message
end
puts JSON.generate(
  numbers: numbers,
  upload: upload.slice(:package_name, :json_key, :mapping_paths, :track, :release_status, :validate_only, :skip_upload_metadata),
  aab: upload[:aab] == aab,
  override: override.slice(:track, :release_status, :validate_only, :mapping_paths),
  signing: signing
)
`,
    {
      GOOGLE_PLAY_JSON_KEY_FILE: jsonKey,
      ANDROID_KEYSTORE_STORE_PASS: "",
      ANDROID_KEYSTORE_KEY_PASS: "",
    },
  );
  expect(result.numbers).toEqual({
    merged: 153,
    next: 5,
    explicit: 9,
    gradleEnvironment: 11,
    conflict:
      "error: Use either build_number or next_google_play:true, not both.",
    aheadOfMerged: 301,
  });
  expect(result.upload).toEqual({
    package_name: "net.a2f0.ct",
    json_key: jsonKey,
    mapping_paths: ["/tmp/mapping.txt"],
    track: "internal",
    release_status: "completed",
    validate_only: false,
    skip_upload_metadata: true,
  });
  expect(result.aab).toBe(true);
  expect(result.override).toEqual({
    track: "alpha",
    release_status: "draft",
    validate_only: true,
  });
  expect(result.signing).toBe(
    `Android release signing is not configured. Missing ANDROID_KEYSTORE_STORE_PASS, ANDROID_KEYSTORE_KEY_PASS in the environment, ${join(scratch, "shared.env")}, or ${join(scratch, "app.env")}.`,
  );
});

test("iOS release lanes resolve the signing team and TestFlight groups", async () => {
  const result = await runLanes(
    `
attempt = lambda do |&block|
  block.call
rescue FastlaneCore::Interface::FastlaneError => e
  "error: #{e.message}"
end
build_number = lambda do |options|
  fastfile.send(:next_ios_release_build_number, options)[:build_number]
rescue FastlaneCore::Interface::FastlaneError => e
  "error: #{e.message}"
end
puts JSON.generate(
  buildNumbers: [
    build_number.call({ build_number: "5" }),
    (ENV["APPLE_BUILD_NUMBER"] = "6"; build_number.call({})),
    build_number.call({ build_number: "5", next_testflight: true })
  ],
  teamFromIosName: fastfile.send(:ios_team_id, {}),
  teamOption: fastfile.send(:ios_team_id, { team_id: "OPTION" }),
  missingTeam: attempt.call { ENV.delete("IOS_TEAM_ID"); ENV.delete("TEAM_ID"); fastfile.send(:require_ios_team_id!, {}) },
  groups: fastfile.send(:testflight_groups, { groups: " Staff, ,Beta " }),
  emptyGroups: fastfile.send(:testflight_groups, { groups: " , " }),
  externalWithoutGroups: attempt.call { fastfile.send(:require_testflight_distribution_options!, { distribute_external: true }) },
  submission: [
    fastfile.send(:testflight_skip_submission?, {}),
    fastfile.send(:testflight_skip_submission?, { distribute_external: true })
  ]
)
`,
    { IOS_TEAM_ID: "IOSTEAM", TEAM_ID: "SHARED" },
  );
  expect(result).toEqual({
    buildNumbers: [
      5,
      6,
      "error: Use either build_number or next_testflight:true, not both.",
    ],
    teamFromIosName: "IOSTEAM",
    teamOption: "OPTION",
    missingTeam:
      "error: iOS release signing requires IOS_TEAM_ID, APPLE_TEAM_ID, DEVELOPMENT_TEAM, FASTLANE_TEAM_ID, TEAM_ID, or the team_id:<id> Fastlane option.",
    groups: ["Staff", "Beta"],
    emptyGroups: null,
    externalWithoutGroups:
      "error: External TestFlight distribution requires TESTFLIGHT_GROUPS or groups:<name,name>.",
    submission: [true, false],
  });
});

test("iOS release lanes take the package version and create profiles with the API key", async () => {
  const { version } = await Bun.file(join(packageRoot, "package.json")).json();
  const result = await runLanes(`
calls = []
fastfile.define_singleton_method(:load_ios_release_secrets_env) {}
fastfile.define_singleton_method(:with_ios_signing_keychain) do |&block|
  calls << "keychain"
  block.call
end
fastfile.define_singleton_method(:app_store_connect_api_key_options) { { key_id: "KEY" } }
fastfile.define_singleton_method(:app_store_connect_api_key) { |options| "api-key:#{options[:key_id]}" }
fastfile.define_singleton_method(:match) { |options| calls << options }
fastfile.runner.execute(:profiles, :ios, {})
fastfile.runner.execute(:profiles, :ios, { force: true })
puts JSON.generate(
  version: fastfile.send(:ios_release_version, {}),
  explicitVersion: fastfile.send(:ios_release_version, { version: "2.0.0" }),
  calls: calls
)
`);
  const profile = {
    type: "appstore",
    app_identifier: "net.a2f0.ct",
    api_key: "api-key:KEY",
    readonly: false,
  };
  expect(result).toEqual({
    version,
    explicitVersion: "2.0.0",
    calls: [
      "keychain",
      { ...profile, force: false },
      "keychain",
      { ...profile, force: true },
    ],
  });
});

test("uploads take the store's next build number unless one is chosen", async () => {
  const result = await runLanes(`
choose = lambda do |platform, options, env = {}|
  env.each { |name, value| ENV[name] = value }
  fastfile.send(:"#{platform}_upload_release_options", options)
ensure
  env.each_key { |name| ENV.delete(name) }
end
puts JSON.generate(
  ios: [
    choose.call("ios", {}),
    choose.call("ios", { build_number: "5" }),
    choose.call("ios", { merged_date: "2026-10-21", changelog: "notes" }),
    choose.call("ios", {}, { "IOS_RELEASE_PR_NUMBER" => "18" })
  ],
  android: [
    choose.call("android", { track: "alpha" }),
    choose.call("android", { merged_pr_number: "18" }),
    choose.call("android", {}, { "ANDROID_VERSION_CODE" => "12" })
  ]
)
`);
  expect(result).toEqual({
    ios: [
      { next_testflight: true },
      { build_number: "5" },
      { merged_date: "2026-10-21", changelog: "notes" },
      {},
    ],
    android: [
      { track: "alpha", next_google_play: true },
      { merged_pr_number: "18" },
      {},
    ],
  });
});

test("sideload lanes install only on the chosen or a detected device", async () => {
  const result = await runLanes(`
serials = %w[R5CT1 emulator-5554]
fastfile.define_singleton_method(:connected_android_device_serials) { [serials, "List of devices"] }
resolve = lambda do |serial|
  serial ? ENV["ANDROID_SERIAL"] = serial : ENV.delete("ANDROID_SERIAL")
  fastfile.send(:resolve_android_device_serial)
rescue FastlaneCore::Interface::FastlaneError => e
  "error: #{e.message}"
end
puts JSON.generate([resolve.call(nil), resolve.call("R5CT1"), resolve.call("emulator-5556")])
`);
  expect(result).toEqual([
    "emulator-5554",
    "R5CT1",
    "error: ANDROID_SERIAL=emulator-5556 is not connected.",
  ]);
});

test("readiness lanes report offline, honor strict mode, and protect their artifact", async () => {
  const ipa = join(scratch, "readiness.ipa");
  const aab = join(scratch, "readiness.aab");
  await Bun.write(ipa, "ipa fixture");
  await Bun.write(aab, "aab fixture");
  const result = await runLanes(`
inspected = []
stores = []
Readiness.define_singleton_method(:ios_artifact) do |report, path, expected|
  inspected << ["ios", path, expected]
  report.add("fixture.ios", "verified", "Artifact inspection called.")
end
Readiness.define_singleton_method(:android_artifact) do |report, path, expected, bundletool:|
  inspected << ["android", path, expected, bundletool]
  report.add("fixture.android", "verified", "Artifact inspection called.")
end
Readiness.define_singleton_method(:android_store) do |report, **options|
  stores << options
  report.add("fixture.store", "verified", "Store inspection called.")
end
error = lambda do |lane, platform, options|
  fastfile.runner.execute(lane, platform, options)
  nil
rescue FastlaneCore::Interface::FastlaneError => e
  e.message
end
output = File.join("${scratch}", "reports", "ios.json")
fastfile.runner.execute(:readiness, :ios, { artifact: "${ipa}", output: output, store: false })
offline = JSON.parse(File.read(output))
File.delete(output)
strict = error.call(:readiness, :ios, { artifact: "${ipa}", output: output, store: false, strict: true })
strict_report = JSON.parse(File.read(output))["result"]
android_output = File.join("${scratch}", "reports", "android.json")
ENV["BUNDLETOOL_JAR"] = "tools/from-env.jar"
fastfile.runner.execute(:readiness, :android, { artifact: "${aab}", output: android_output, track: "beta" })
android = JSON.parse(File.read(android_output))
fastfile.runner.execute(:readiness, :android, { artifact: "${aab}", output: android_output, store: false, bundletool: "tools/explicit.jar" })
android_offline = JSON.parse(File.read(android_output))
puts JSON.generate(
  offline: offline,
  strict: strict,
  strictReport: strict_report,
  android: android,
  androidOffline: android_offline,
  inspected: inspected,
  stores: stores.map { |options| options.merge(key_path: File.basename(options[:key_path])) },
  defaults: fastfile.send(:readiness_options, {}, "ios", "/fixture/candidate.ipa"),
  errors: {
    overwrite: error.call(:readiness, :ios, { artifact: "${ipa}", output: "${ipa}", store: false }),
    receipt: error.call(:readiness, :ios, { artifact: "${ipa}", output: "${ipa}.build.json", store: false }),
    timeout: error.call(:readiness, :ios, { wait_timeout: "abc" }),
    longTimeout: error.call(:readiness, :ios, { wait_timeout: "1801" }),
    track: error.call(:readiness, :android, { track: "qa" }),
    store: error.call(:readiness, :ios, { store: "maybe" })
  }
)
`);
  const status = (
    report: { checks: { id: string; status: string }[] },
    id: string,
  ) => report.checks.find((check) => check.id === id)?.status;
  const repoRoot = resolve(packageRoot, "../..");
  const app = "net.a2f0.ct";

  expect(status(result.offline, "fixture.ios")).toBe("verified");
  expect(status(result.offline, "store.ios")).toBe("unverified");
  expect(status(result.offline, "manual.accessibility_devices")).toBe(
    "unverified",
  );
  expect(result.offline.result).toBe("incomplete");
  expect(result.strict).toStartWith("Readiness is incomplete");
  expect(result.strictReport).toBe("incomplete");
  expect(status(result.android, "fixture.store")).toBe("verified");
  expect(status(result.androidOffline, "store.android")).toBe("unverified");
  expect(result.inspected).toEqual([
    [
      "ios",
      ipa,
      {
        targets: { [app]: [] },
        privacy: {
          tracking: false,
          collected_data_types: {
            NSPrivacyCollectedDataTypeEmailAddress: {
              linked: true,
              tracking: false,
              purposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
            },
          },
          accessed_api_reasons: {},
        },
      },
    ],
    ["ios", ipa, expect.objectContaining({ targets: { [app]: [] } })],
    [
      "android",
      aab,
      {
        identifier: app,
        permissions: [
          "android.permission.INTERNET",
          "android.permission.USE_BIOMETRIC",
          "android.permission.USE_FINGERPRINT",
          `${app}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
        ],
        minified: false,
      },
      resolve(repoRoot, "tools/from-env.jar"),
    ],
    [
      "android",
      aab,
      expect.objectContaining({ identifier: app }),
      resolve(repoRoot, "tools/explicit.jar"),
    ],
  ]);
  expect(result.stores).toEqual([
    {
      package: app,
      key_path: "google-play-service-account-admin.json",
      listing: { locales: ["en-US"], screenshot_locale: "en-US" },
      track: "beta",
    },
  ]);
  expect(result.defaults).toEqual([
    "/fixture/candidate.ipa",
    resolve(repoRoot, ".readiness/production/ios.json"),
  ]);
  expect(result.errors).toEqual({
    overwrite: "Report output must not overwrite its artifact or build receipt",
    receipt: "Report output must not overwrite its artifact or build receipt",
    timeout: "wait_timeout must be between 0 and 1800 seconds",
    longTimeout: "wait_timeout must be between 0 and 1800 seconds",
    track:
      'Unsupported Play track "qa"; use one of production, beta, alpha, internal',
    store: "Invalid boolean for store: maybe. Expected true or false.",
  });
});

test("iOS readiness separates precheck rejection, setup errors, and a skipped precheck", async () => {
  const ipa = join(scratch, "precheck.ipa");
  await Bun.write(ipa, "ipa fixture");
  const result = await runLanes(`
calls = []
Readiness.define_singleton_method(:ios_artifact) { |_report, _path, _expected| nil }
Readiness.define_singleton_method(:ios_store) do |report, app_identifier:, listing:, timeout:|
  calls << { app: app_identifier, listing: listing, timeout: timeout }
  report.add("fixture.store", "verified", "Store inspection called.")
end
fastfile.define_singleton_method(:load_store_secrets_env) {}
fastfile.define_singleton_method(:app_store_connect_api_key_options) { { key_id: "KEY" } }
fastfile.define_singleton_method(:app_store_connect_api_key) { |_options| "api-key" }
mode = nil
fastfile.define_singleton_method(:precheck) do |api_key:, app_identifier:, include_in_app_purchases:|
  calls << { precheck: app_identifier, api_key: api_key, purchases: include_in_app_purchases }
  # Precheck reports rejected metadata, and fastlane setup problems, as user errors.
  FastlaneCore::UI.user_error!("precheck found one or more potential problems that must be addressed") if mode == "rejected"
  FastlaneCore::UI.user_error!("private authentication diagnostic") if mode == "error"

  true
end
reports = %w[pass rejected error skipped].to_h do |name|
  mode = name
  output = File.join("${scratch}", "precheck", "#{name}.json")
  fastfile.runner.execute(:readiness, :ios, { artifact: "${ipa}", output: output, precheck: name != "skipped", wait_timeout: "30" })
  [name, JSON.parse(File.read(output))]
end
puts JSON.generate(reports: reports, calls: calls)
`);
  const status = (
    report: { checks: { id: string; status: string }[] },
    id: string,
  ) => report.checks.find((check) => check.id === id)?.status;
  const app = "net.a2f0.ct";

  expect(status(result.reports.pass, "store.precheck")).toBe("verified");
  expect(status(result.reports.pass, "fixture.store")).toBe("verified");
  expect(status(result.reports.rejected, "store.precheck")).toBe("failed");
  expect(status(result.reports.error, "store.precheck")).toBe("unverified");
  expect(JSON.stringify(result.reports.error)).not.toContain(
    "private authentication diagnostic",
  );
  expect(status(result.reports.skipped, "store.precheck")).toBe("unverified");
  const store = {
    app,
    listing: { locales: ["en-US"], screenshot_locale: "en-US" },
    timeout: 30,
  };
  const precheck = { precheck: app, api_key: "api-key", purchases: false };
  expect(result.calls).toEqual([
    store,
    precheck,
    store,
    precheck,
    store,
    precheck,
    store,
  ]);
});

test("release builds record their source before building and a receipt after", async () => {
  const ipa = join(scratch, "receipt.ipa");
  await Bun.write(ipa, "ipa fixture");
  const result = await runLanes(`
events = []
source = { "commit" => "a" * 40, "dirty" => false }
Readiness.define_singleton_method(:source) do |root|
  events << ["source", root]
  source
end
Readiness.define_singleton_method(:record_build) do |artifact, recorded, root:|
  events << ["receipt", artifact, recorded, root]
end
fastfile.define_singleton_method(:sh) { |command| events << ["sh", command] }
fastfile.define_singleton_method(:load_ios_release_secrets_env) {}
fastfile.define_singleton_method(:load_android_release_secrets_env) {}
fastfile.define_singleton_method(:next_ios_release_build_number) do |_options|
  { build_number: 7, version: "1.0", merged_pr_number: nil, testflight_latest_build_number: nil }
end
fastfile.define_singleton_method(:next_android_release_build_number) do |_options|
  { build_number: 7, merged_pr_number: nil, google_play_latest_build_number: nil }
end
fastfile.define_singleton_method(:require_ios_team_id!) { |_options| "TEAM" }
fastfile.define_singleton_method(:require_android_release_signing!) {}
fastfile.define_singleton_method(:ensure_release_ios_capacitor_sync!) {}
fastfile.define_singleton_method(:ensure_release_capacitor_sync!) {}
SwiftPackagePins.define_singleton_method(:verify_around) { |_path, &block| block.call }
fastfile.define_singleton_method(:with_ios_signing_keychain) { |&block| block.call }
fastfile.define_singleton_method(:install_ios_appstore_signing_assets!) { "profile" }
fastfile.define_singleton_method(:configure_ios_manual_signing!) { |_profile, _team| }
fastfile.define_singleton_method(:build_app) do |**|
  events << ["build_app"]
  "${ipa}"
end
fastfile.define_singleton_method(:require_ios_testflight_assets!) { |path| [path] }
fastfile.define_singleton_method(:run_android_gradle) { |*arguments| events << ["gradle", arguments.first] }
aab = Fastlane::FastFile.const_get(:RELEASE_AAB_PATH)
fastfile.define_singleton_method(:require_android_play_release_assets!) { [aab] }
fastfile.runner.execute(:build_release, :ios, {})
ios = events.dup
events.clear
fastfile.runner.execute(:build_release, :android, {})
puts JSON.generate(ios: ios, android: events, aab: aab)
`);
  const repoRoot = resolve(packageRoot, "../..");
  const source = { commit: "a".repeat(40), dirty: false };

  expect(result.ios.at(0)).toEqual(["source", repoRoot]);
  expect(result.ios.slice(-2)).toEqual([
    ["build_app"],
    ["receipt", ipa, source, repoRoot],
  ]);
  expect(result.android.at(0)).toEqual(["source", repoRoot]);
  expect(result.android.slice(-2)).toEqual([
    ["gradle", "bundleRelease"],
    ["receipt", result.aab, source, repoRoot],
  ]);
});
