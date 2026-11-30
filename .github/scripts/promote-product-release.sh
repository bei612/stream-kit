#!/usr/bin/env bash
set -euo pipefail
[[ ${SOURCE_RUN_ID:-} =~ ^[1-9][0-9]*$ ]] || { echo 'Expected a successful product run ID' >&2; exit 1; }
[[ ${INSTALLER_ACCEPTANCE_RUN_ID:-} =~ ^[1-9][0-9]*$ ]] || { echo 'Expected the Windows installer acceptance run ID' >&2; exit 1; }
[[ ${RELEASE_TAG:-} =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-preview\.[0-9]+(\.[0-9]+)*|-rc\.[1-9][0-9]*)?$ ]] || { echo 'Expected a new stable, candidate or preview version tag' >&2; exit 1; }
if [[ -n ${LINUX_RUN_ID:-} ]]; then
  [[ $LINUX_RUN_ID =~ ^[1-9][0-9]*$ && -n ${ANDROID_RUN_ID:-} ]] || {
    echo 'A separate Linux run ID is supported only when promoting a signed Android build' >&2
    exit 1
  }
fi
if [[ -n ${ANDROID_RUN_ID:-} && -z ${LINUX_RUN_ID:-} ]]; then
  echo 'Unified promotion requires the matching Ubuntu installer run ID' >&2
  exit 1
fi
mkdir -p artifacts/promotion
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN_ID" > artifacts/promotion/source-run.json
jq -e --arg repo "$GITHUB_REPOSITORY" '
  .path == ".github/workflows/windows-product-release.yml" and
  .head_repository.full_name == $repo and .head_branch == "main" and
  .event == "workflow_dispatch" and (.head_sha | test("^[a-f0-9]{40}$"))
' artifacts/promotion/source-run.json > /dev/null
source_commit=$(jq -r .head_sha artifacts/promotion/source-run.json)
reviewed_notes="deploy/releases/${RELEASE_TAG#v}.md"
if [[ -n ${ANDROID_RUN_ID:-} ]]; then
  [[ -f $reviewed_notes ]] || { echo "Missing reviewed release notes: $reviewed_notes" >&2; exit 1; }
  git fetch --no-tags origin "refs/tags/$RELEASE_TAG" ||
    { echo 'Push the release tag at the verified source revision before promotion' >&2; exit 1; }
  [[ $(git rev-parse 'FETCH_HEAD^{commit}') == "$source_commit" ]] ||
    { echo 'Release tag points to another revision' >&2; exit 1; }
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$SOURCE_RUN_ID/jobs?filter=latest&per_page=100" > artifacts/promotion/source-jobs.json
  jq -e '
    def passed($name): [.jobs[] | select(.name == $name and .status == "completed" and .conclusion == "success")] | length == 1;
    passed("Source-built Windows unified installer") and passed("Source SBOM")
  ' artifacts/promotion/source-jobs.json > /dev/null
else
  jq -e '.status == "completed" and .conclusion == "success"' artifacts/promotion/source-run.json > /dev/null
fi
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$INSTALLER_ACCEPTANCE_RUN_ID" > artifacts/promotion/acceptance-run.json
jq -e --arg repo "$GITHUB_REPOSITORY" '
  .status == "completed" and (.conclusion == "success" or .conclusion == "failure") and
  .path == ".github/workflows/windows-installer-acceptance.yml" and
  .head_repository.full_name == $repo and .head_branch == "main" and
  (.event == "workflow_run" or .event == "workflow_dispatch")
' artifacts/promotion/acceptance-run.json > /dev/null
gh run download "$INSTALLER_ACCEPTANCE_RUN_ID" --repo "$GITHUB_REPOSITORY" --name windows-installed-service-acceptance --dir artifacts/promotion/acceptance
for name in windows-product-installer windows-product-sbom; do
  gh run download "$SOURCE_RUN_ID" --repo "$GITHUB_REPOSITORY" --name "$name-$source_commit" --dir "artifacts/promotion/$name"
done
windows=artifacts/promotion/windows-product-installer
sbom=artifacts/promotion/windows-product-sbom/stream-kit-sbom.spdx.json
jq -e --arg commit "$source_commit" '
  .commit == $commit and .installer_source_commit == $commit and
  .reused_payload == false and .platform == "windows" and .architecture == "amd64" and
  .payload_profile == "runtime"
' "$windows/installer-manifest.json" > /dev/null
jq -e '.spdxVersion | startswith("SPDX-")' "$sbom" > /dev/null
acceptance=artifacts/promotion/acceptance/installer-acceptance/result.json
reboot_acceptance=()

download_windows11_evidence() {
  local run="$1" output="$2" allow_cleanup_observer_failure="$3" acceptance_commit
  acceptance_commit=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run" |
    jq -er --arg repo "$GITHUB_REPOSITORY" --argjson allow_failure "$allow_cleanup_observer_failure" '
      select(.status == "completed" and (.conclusion == "success" or ($allow_failure and .conclusion == "failure")) and
        .path == ".github/workflows/windows11-reboot-acceptance.yml" and
        .head_repository.full_name == $repo and .head_branch == "main" and .event == "workflow_dispatch")
      | .head_sha | select(test("^[a-f0-9]{40}$"))')
  gh run download "$run" --repo "$GITHUB_REPOSITORY" --name windows11-reboot-evidence --dir "$output"
  jq -e --arg commit "$acceptance_commit" --arg source "$source_commit" '
    .acceptance_commit == $commit and .source_commit == $source' "$output/provenance.json" > /dev/null
}

verify_linux_installed_service() {
  if [[ ! $RELEASE_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then return 0; fi
  local product_run=$1 manifest=$2 evidence=artifacts/promotion/linux-installed-service
  local acceptance_run=${LINUX_INSTALLED_SERVICE_RUN_ID:-}
  [[ $acceptance_run =~ ^[1-9][0-9]*$ ]] ||
    { echo 'Stable publication requires Ubuntu installed service acceptance with startup_conflict=true' >&2; exit 1; }
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$acceptance_run" |
    jq -e --arg repo "$GITHUB_REPOSITORY" '
      .status == "completed" and .conclusion == "success" and
      .path == ".github/workflows/linux-installed-service-acceptance.yml" and
      .head_repository.full_name == $repo and .head_branch == "main" and .event == "workflow_dispatch"
    ' > /dev/null
  gh run download "$acceptance_run" --repo "$GITHUB_REPOSITORY" --name linux-installed-service-evidence --dir "$evidence"
  jq -e --arg source "$source_commit" --argjson product_run "$product_run" --slurpfile manifest "$manifest" '
    def positive_integer: type == "number" and . > 0 and floor == .;
    .passed == true and .stage == "complete" and .exit_code == 0 and .source_commit == $source and
    .product_run_id == $product_run and .installer_sha256 == $manifest[0].installer.sha256 and
    .service_enabled_by_installer == true and .systemd_stop_and_disable_verified == true and
    .runtime_configuration_preserved_after_uninstall == true and
    (.startup_bind_failures | positive_integer) and .startup_bind_failures >= 3 and
    (.automatic_start_pid | positive_integer) and (.recovered_service_pid | positive_integer) and
    .automatic_start_pid != .recovered_service_pid
  ' "$evidence/result.json" > /dev/null
}

verify_linux_web_audio() {
  if [[ ! $RELEASE_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then return 0; fi
  local product_run=$1 manifest=$2 evidence=artifacts/promotion/linux-web-audio
  local acceptance_run=${LINUX_WEB_AUDIO_RUN_ID:-}
  [[ $acceptance_run =~ ^[1-9][0-9]*$ ]] ||
    { echo 'Stable publication requires Ubuntu Web audio acceptance for the exact installer' >&2; exit 1; }
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$acceptance_run" |
    jq -e --arg repo "$GITHUB_REPOSITORY" '
      .status == "completed" and .conclusion == "success" and
      .path == ".github/workflows/android-stream-audio.yml" and
      .head_repository.full_name == $repo and .head_branch == "main" and .event == "workflow_dispatch"
    ' > /dev/null
  gh run download "$acceptance_run" --repo "$GITHUB_REPOSITORY" --name linux-web-audio-evidence --dir "$evidence"
  local reports=("$evidence"/source-stream/*/browser/result.json)
  [[ ${#reports[@]} -eq 1 && -f ${reports[0]} ]]
  jq -e --arg source "$source_commit" --argjson product_run "$product_run" \
    --slurpfile expected "$manifest" --slurpfile accepted "$evidence/input-download/installer-manifest.json" \
    --slurpfile producer "$evidence/input-download/product-run.json" '
    $producer[0].id == $product_run and $producer[0].head_sha == $source and
    $accepted[0].commit == $source and $accepted[0].installer.sha256 == $expected[0].installer.sha256 and
    .passed == true and .observed_control_commit == $source and
    .program_audio_observation == "playing_product_element_and_decoded_receiver_track" and
    (.program_audio_db | length == 2 and all(.[]; type == "number" and . > -65)) and
    .control_transfer.unique_controller == true and .target_recording.passed == true and
    .microphone_capture_released_on_revocation == true and .scoped_stop.acknowledged == true
  ' "${reports[0]}" > /dev/null
}

upgrade_enabled=$(jq -r '.upgrade_engine.embedded == true' "$windows/installer-manifest.json")
if [[ $upgrade_enabled == true ]]; then
  jq -e --slurpfile runtime third_party-manifests/windows-upgrade-runtime.json '
    $runtime[0].schema_version == 1 and
    .upgrade_engine.node_version == ("v" + $runtime[0].version) and
    .upgrade_engine.node_exe_sha256 == $runtime[0].node_exe_sha256 and
    .upgrade_engine.notice_sha256 == $runtime[0].notice_sha256
  ' "$windows/installer-manifest.json" > /dev/null ||
    { echo 'Installer upgrade runtime differs from the approved publication dependency' >&2; exit 1; }
  jq -e --slurpfile runtime third_party-manifests/windows-upgrade-runtime.json '
    $runtime[0] as $r |
    [.packages[] | select(.SPDXID == "SPDXRef-NodeJS-Windows-Upgrade" and
      .versionInfo == $r.version and .downloadLocation == $r.archive_url and
      any(.checksums[]; .algorithm == "SHA256" and .checksumValue == $r.archive_sha256))] | length == 1
  ' "$sbom" > /dev/null ||
    { echo 'Release SBOM is missing the verified Windows upgrade runtime' >&2; exit 1; }
fi
if [[ $RELEASE_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
   [[ -n ${ANDROID_RUN_ID:-} || $upgrade_enabled == true ]]; then
  [[ ${WINDOWS11_REBOOT_RUN_ID:-} =~ ^[1-9][0-9]*$ ]] ||
    { echo 'Stable publication requires a complete Windows 11 installer lifecycle run ID' >&2; exit 1; }
  reboot=artifacts/promotion/windows11-reboot
  download_windows11_evidence "$WINDOWS11_REBOOT_RUN_ID" "$reboot" false
  node scripts/verify-windows-android-promotion.mjs --windows11-reboot \
    "$windows/installer-manifest.json" "$reboot/guest.json" "$reboot/result.json"
  if jq -e '.conclusion == "failure"' artifacts/promotion/acceptance-run.json > /dev/null; then
    jq -e '.install_exit == 3010 and .reboot_required == true and .passed == false' "$acceptance" > /dev/null
    reboot_acceptance=("$reboot/guest.json" "$reboot/result.json")
  fi
  if [[ $upgrade_enabled == true ]]; then
    [[ ${WINDOWS11_UPGRADE_RUN_ID:-} =~ ^[1-9][0-9]*$ && $WINDOWS11_UPGRADE_RUN_ID != "$WINDOWS11_REBOOT_RUN_ID" ]] ||
      { echo 'Stable publication requires distinct clean and in-place Win11 reboot acceptance' >&2; exit 1; }
    upgrade=artifacts/promotion/windows11-upgrade
    download_windows11_evidence "$WINDOWS11_UPGRADE_RUN_ID" "$upgrade" false
    jq -e '.upgrade_baseline_run_id | type == "number"' "$upgrade/provenance.json" > /dev/null
    node scripts/verify-windows-android-promotion.mjs --windows11-upgrade \
      "$windows/installer-manifest.json" "$upgrade/guest.json" "$upgrade/result.json"
  fi
  lan_run=${WINDOWS11_LAN_RUN_ID:-$WINDOWS11_REBOOT_RUN_ID}
  [[ $lan_run =~ ^[1-9][0-9]*$ ]] || { echo 'Expected the exact-installer Windows 11 LAN run ID' >&2; exit 1; }
  lan="$reboot"
  if [[ $lan_run != "$WINDOWS11_REBOOT_RUN_ID" ]]; then
    lan=artifacts/promotion/windows11-lan
    download_windows11_evidence "$lan_run" "$lan" true
  fi
  node scripts/verify-windows-android-promotion.mjs --windows11-lan \
    "$windows/installer-manifest.json" "$lan/result.json" "$lan/windows-lan-client.json"
fi
if [[ ${#reboot_acceptance[@]} == 0 ]]; then
  jq -e '.conclusion == "success"' artifacts/promotion/acceptance-run.json > /dev/null
fi

if [[ -n ${ANDROID_RUN_ID:-} ]]; then
  [[ $ANDROID_RUN_ID =~ ^[0-9]+$ ]] || { echo 'Expected a signed Android run ID' >&2; exit 1; }
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$ANDROID_RUN_ID" > artifacts/promotion/android-run.json
  jq -e --arg repo "$GITHUB_REPOSITORY" --arg commit "$source_commit" '
    .status == "completed" and .conclusion == "success" and
    .path == ".github/workflows/android-release.yml" and .head_sha == $commit and
    .head_repository.full_name == $repo and .head_branch == "main" and .event == "workflow_dispatch"
  ' artifacts/promotion/android-run.json > /dev/null
  android=artifacts/promotion/android-candidate
  gh run download "$ANDROID_RUN_ID" --repo "$GITHUB_REPOSITORY" --name stream-kit-android-release-candidate --dir "$android"
  release_assets=artifacts/promotion/windows-android-assets
  linux_artifact=artifacts/promotion/linux-product-installer
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$LINUX_RUN_ID" > artifacts/promotion/linux-run.json
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$LINUX_RUN_ID/jobs?filter=latest&per_page=100" > artifacts/promotion/linux-jobs.json
  node scripts/verify-windows-android-promotion.mjs --linux-run artifacts/promotion/linux-run.json \
    artifacts/promotion/linux-jobs.json "$GITHUB_REPOSITORY" "$LINUX_RUN_ID" "$source_commit" "$RELEASE_TAG"
  gh run download "$LINUX_RUN_ID" --repo "$GITHUB_REPOSITORY" --name "linux-product-installer-$source_commit" --dir "$linux_artifact"
  verify_linux_installed_service "$LINUX_RUN_ID" "$linux_artifact/installer/installer-manifest.json"
  verify_linux_web_audio "$LINUX_RUN_ID" "$linux_artifact/installer/installer-manifest.json"
  publication=$(node scripts/verify-windows-android-promotion.mjs "$windows" "$android" "$sbom" "$acceptance" "$RELEASE_TAG" "$release_assets" "$linux_artifact/installer" "${reboot_acceptance[@]}")
  draft_args=()
  final_args=(--latest)
  if jq -e '.prerelease == true' <<< "$publication" > /dev/null; then
    draft_args=(--prerelease)
    final_args=(--prerelease --latest=false)
  fi
  assets=("$release_assets"/*)
  if gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json isDraft > artifacts/promotion/draft.json 2>/dev/null; then
    jq -e '.isDraft == true' artifacts/promotion/draft.json > /dev/null
    gh release upload "$RELEASE_TAG" "${assets[@]}" --repo "$GITHUB_REPOSITORY" --clobber
  else
    gh release create "$RELEASE_TAG" "${assets[@]}" --repo "$GITHUB_REPOSITORY" --verify-tag --draft "${draft_args[@]}" --title "$RELEASE_TAG" --notes-file "$reviewed_notes"
  fi
  release_id=$(gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json databaseId --jq .databaseId)
  gh api "repos/$GITHUB_REPOSITORY/releases/$release_id/assets" > artifacts/promotion/draft-assets.json
  node scripts/verify-windows-android-promotion.mjs --uploaded artifacts/promotion/draft-assets.json "${assets[@]}"
  gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false "${final_args[@]}" --notes-file "$reviewed_notes"
  exit 0
fi

gh run download "$SOURCE_RUN_ID" --repo "$GITHUB_REPOSITORY" --name "linux-product-installer-$source_commit" --dir artifacts/promotion/linux-product-installer
# The Linux artifact has a common parent containing installer/ and the native
# acceptance log. Preserve that producer layout when locating the signed-off
# payload instead of assuming upload-artifact flattened both directories.
linux=artifacts/promotion/linux-product-installer/installer
verify_linux_installed_service "$SOURCE_RUN_ID" "$linux/installer-manifest.json"
verify_linux_web_audio "$SOURCE_RUN_ID" "$linux/installer-manifest.json"
jq -e --arg commit "$source_commit" '
  .commit == $commit and .platform == "linux" and .architecture == "amd64" and
  .distribution == "ubuntu-24.04" and .payload_profile == "runtime"
' "$linux/installer-manifest.json" > /dev/null
node scripts/verify-product-promotion.mjs "$windows/installer-manifest.json" "$linux/installer-manifest.json" "$RELEASE_TAG" "$acceptance" "${reboot_acceptance[@]}" > artifacts/promotion/product-release.json
(cd "$windows" && sha256sum -c SHA256SUMS.txt)
(cd "$linux" && sha256sum -c SHA256SUMS)
# Match the binary bytes against the source-bound manifests as well as the
# detached checksum files. No cancelled/partial run or mixed revision is promoted.
win_file=$(jq -r .file.name "$windows/installer-manifest.json")
linux_file=$(jq -r .installer.file "$linux/installer-manifest.json")
[[ $(sha256sum "$windows/$win_file" | cut -d ' ' -f 1) == $(jq -r .file.sha256 "$windows/installer-manifest.json") ]]
[[ $(sha256sum "$linux/$linux_file" | cut -d ' ' -f 1) == $(jq -r .installer.sha256 "$linux/installer-manifest.json") ]]
git fetch --no-tags origin "$source_commit"
notes_path=$(jq -r .notes artifacts/promotion/product-release.json)
# Deployment evidence is available after the immutable build. Reviewed notes
# belong to this publication revision; the tag and both payloads remain bound
# to the original source commit. Candidates require explicit release scope.
if [[ -f "$reviewed_notes" ]]; then
  cp "$reviewed_notes" artifacts/promotion/release-notes.md
elif [[ $(jq -r .publication_channel artifacts/promotion/product-release.json) == candidate ]]; then
  echo 'Candidate publication requires committed version-specific release notes' >&2; exit 1
else
  git show "$source_commit:$notes_path" > artifacts/promotion/release-notes.md
fi
# Version refs are created through the release operator's existing Git write
# transport. GITHUB_TOKEN can upload releases but cannot tag an older revision
# whose workflow files differ from main without a separate workflows grant.
# Keep that credential boundary explicit; promotion never widens permissions,
# stores a deploy key, changes the target revision, or starts another build.
git ls-remote --exit-code origin "refs/tags/$RELEASE_TAG" > /dev/null || { echo 'Push the release tag at the verified source revision before promotion' >&2; exit 1; }
git fetch --no-tags origin "refs/tags/$RELEASE_TAG"
[[ $(git rev-parse 'FETCH_HEAD^{commit}') == "$source_commit" ]] || { echo 'Release tag points to another revision' >&2; exit 1; }
mv "$linux/installer-manifest.json" "$linux/linux-installer-manifest.json"
mv "$linux/SHA256SUMS" "$linux/Linux-SHA256SUMS.txt"
channel_args=()
if [[ $(jq -r .prerelease artifacts/promotion/product-release.json) == true ]]; then channel_args+=(--prerelease); fi
gh release create "$RELEASE_TAG" "$windows/$win_file" "$windows/installer-manifest.json" "$windows/SHA256SUMS.txt" "$linux/$linux_file" "$linux/linux-installer-manifest.json" "$linux/Linux-SHA256SUMS.txt" "$sbom" --repo "$GITHUB_REPOSITORY" --verify-tag "${channel_args[@]}" --title "$RELEASE_TAG" --notes-file artifacts/promotion/release-notes.md
