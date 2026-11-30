#!/usr/bin/env bash
# Installs only on an ephemeral Ubuntu Actions runner and an unused local user.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $EUID != 0 ]]
[[ $# == 1 && ${EXPECTED_RUNTIME_COMMIT:-} =~ ^[a-f0-9]{40}$ && ${PRODUCT_RUN_ID:-} =~ ^[1-9][0-9]*$ ]]
[[ ${OFFLINE_REMOVAL_ONLY:-false} != true || ${STARTUP_CONFLICT:-false} != true ]]
installer=$(realpath "$1")
[[ $installer == "$GITHUB_WORKSPACE"/artifacts/installed-service-input/*-setup.run ]]
installer_hash=$(sha256sum -- "$installer" | cut -d ' ' -f 1)
[[ ! -e /opt/stream-kit && ! -L /opt/stream-kit && ! -e /var/lib/stream-kit ]]
if dpkg-query -W stream-kit >/dev/null 2>&1; then
  echo 'The acceptance machine already has a platform package' >&2
  exit 1
fi
[[ -z $(ss -H -lnt '( sport = :9000 or sport = :8080 or sport = :47989 )') ]]
owner=streamkit-install-test
home=/home/$owner
if getent passwd "$owner" >/dev/null; then
  echo 'The fixture account already exists' >&2
  exit 1
fi
evidence="$GITHUB_WORKSPACE/artifacts/linux-installed-service"
mkdir -p "$evidence"
stage=prepare
pid_before=0
pid_after=0
enabled_at_install=false
data_preserved=false
systemd_uninstalled=false
startup_bind_failures=0
owner_created=false
display_pid=''
port_holder_pid=''
installed=false
uid=''
capture_bootstrap_diagnostic() {
  local root="$home/.local/share/stream-kit"
  local renderer=/opt/stream-kit/sunshine/bin/sunshine
  local setup stage_dir log version_rc credentials_rc clean_credentials_rc class file_error path_area
  setup=$(sudo find "$root" -mindepth 3 -maxdepth 3 -type f -name sunshine.conf -print -quit 2>/dev/null)
  [[ -n $setup && -x $renderer ]] || return 0
  log=$(mktemp "$RUNNER_TEMP/stream-kit-native-diagnostic.XXXXXXXX")
  as_owner "$renderer" --version > "$log" 2>&1
  version_rc=$?
  stage_dir=$(dirname -- "$(dirname -- "$setup")")
  bootstrap_replay() {
    openssl rand -hex 24 | jq -R -c '{name:"disposable-ci-diagnostic",password:.}' |
      sudo env CONFIGURATION_DIRECTORY="$foreign_config" XDG_CONFIG_HOME="$foreign_config" \
        runuser -u "$owner" -- env "$@" HOME="$home" XDG_RUNTIME_DIR="/run/user/$uid" \
        DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
        bash -c 'cd -- "$1" && exec "$2" "$3" --creds-stdin' _ "$stage_dir" "$renderer" "$setup"
  }
  bootstrap_replay >> "$log" 2>&1
  credentials_rc=$?
  class=unclassified
  if grep -Fq 'error while loading shared libraries' "$log"; then class=renderer_dependency_missing
  elif grep -Fq 'Failed to sanitize the environment' "$log"; then class=renderer_environment
  elif grep -Fq 'Failed to apply config' "$log"; then class=renderer_configuration
  elif grep -Fq 'error writing to the credentials file' "$log"; then class=renderer_credential_write
  elif grep -Fq 'Invalid credential lengths' "$log"; then class=diagnostic_input
  elif grep -Fq 'Permission denied' "$log"; then class=renderer_permission
  elif grep -Fq 'unrecognised option' "$log"; then class=renderer_option
  elif (( credentials_rc == 0 )); then class=renderer_command_passed_in_replay
  fi
  file_error=other
  if grep -Fq 'cannot copy file' "$log"; then file_error=copy_file
  elif grep -Eq 'cannot create directories|create_directories' "$log"; then file_error=create_directories
  elif grep -Fq 'cannot get file status' "$log"; then file_error=status
  elif grep -Fq 'Permission denied' "$log"; then file_error=permission_denied
  elif grep -Fq 'No such file or directory' "$log"; then file_error=not_found
  fi
  path_area=other
  if grep -F 'Failed to apply config' "$log" | grep -Fq '["/opt/stream-kit'; then path_area=installed_program
  elif grep -F 'Failed to apply config' "$log" | grep -Fq "[\"$stage_dir/"; then path_area=setup_stage
  elif grep -F 'Failed to apply config' "$log" | grep -Fq "[\"$home/"; then path_area=render_user_home
  elif grep -F 'Failed to apply config' "$log" | grep -Fq '["/home/'; then path_area=other_home
  fi
  : > "$log"
  bootstrap_replay -u CONFIGURATION_DIRECTORY -u XDG_CONFIG_HOME > "$log" 2>&1
  clean_credentials_rc=$?
  jq -n --arg class "$class" --arg file_error "$file_error" --arg path_area "$path_area" \
    --argjson version_exit "$version_rc" --argjson credentials_exit "$credentials_rc" \
    --argjson clean_credentials_exit "$clean_credentials_rc" \
    '{classification:$class,file_error:$file_error,path_area:$path_area,version_exit:$version_exit,
      credentials_exit:$credentials_exit,credentials_without_external_config_exit:$clean_credentials_exit}' > "$evidence/bootstrap-diagnostic.json"
  rm -f -- "$log"
}
cleanup() {
  local status=$?
  set +e
  if [[ -n "$port_holder_pid" ]]; then
    kill "$port_holder_pid" 2>/dev/null
    wait "$port_holder_pid" 2>/dev/null
  fi
  if [[ $stage == actual_install && $owner_created == true && -n $uid ]]; then capture_bootstrap_diagnostic; fi
  if [[ $installed == true ]] || { [[ $stage == actual_install ]] && dpkg-query -W stream-kit >/dev/null 2>&1; }; then
    sudo apt-get remove -y stream-kit > "$evidence/fallback-remove.log" 2>&1
  fi
  if [[ $owner_created == true ]]; then
    if [[ -n $uid ]]; then
      sudo systemctl stop "user@$uid.service" "user-runtime-dir@$uid.service" >/dev/null 2>&1
    fi
    if [[ -n "$display_pid" ]]; then kill "$display_pid" 2>/dev/null; wait "$display_pid" 2>/dev/null; fi
  fi
  jq -n --arg stage "$stage" --arg source "$EXPECTED_RUNTIME_COMMIT" --argjson code "$status" \
    --arg installer_hash "$installer_hash" --argjson product_run "$PRODUCT_RUN_ID" \
    --argjson enabled_at_install "$enabled_at_install" --argjson pid_before "${pid_before:-0}" --argjson pid_after "${pid_after:-0}" \
    --argjson systemd_uninstalled "$systemd_uninstalled" --argjson data_preserved "$data_preserved" \
    --argjson startup_bind_failures "$startup_bind_failures" \
    '{source_commit:$source,installer_sha256:$installer_hash,product_run_id:$product_run,
      stage:$stage,exit_code:$code,passed:($code==0 and $stage=="complete"),
      service_enabled_by_installer:$enabled_at_install,automatic_start_pid:$pid_before,
      recovered_service_pid:$pid_after,systemd_stop_and_disable_verified:$systemd_uninstalled,
      startup_bind_failures:$startup_bind_failures,
      runtime_configuration_preserved_after_uninstall:$data_preserved}' > "$evidence/result.json"
  exit "$status"
}
trap cleanup EXIT
sudo useradd --create-home --home-dir "$home" --shell /bin/bash "$owner"
owner_created=true
uid=$(id -u "$owner")
# Exercise provisioning from an administrator with a private service/app data
# directory. The selected rendering user must resolve its own configuration.
foreign_config=$(mktemp -d "$RUNNER_TEMP/stream-kit-admin-config.XXXXXXXX")
as_owner() {
  sudo -H -u "$owner" -- env XDG_RUNTIME_DIR="/run/user/$uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@"
}
user_service() { as_owner systemctl --user "$@"; }

stage=actual_install
sudo env CONFIGURATION_DIRECTORY="$foreign_config" XDG_CONFIG_HOME="$foreign_config" \
  bash "$installer" --user "$owner" --no-start > "$evidence/installer.log" 2>&1
installed=true
service=stream-kit.service
data="$home/.local/share/stream-kit/runtime/orchestrator.json"
[[ $(as_owner stat -c %a "$data") == 600 ]]
hash_before=$(as_owner sha256sum -- "$data" | cut -d ' ' -f 1)
start_link="$home/.config/systemd/user/default.target.wants/$service"
[[ $(sudo readlink -f "$start_link") == "/usr/lib/systemd/user/$service" ]]
enabled_at_install=true

if [[ ${OFFLINE_REMOVAL_ONLY:-false} == true ]]; then
  stage=offline_removal
  sudo systemctl stop "user@$uid.service" "user-runtime-dir@$uid.service"
  [[ ! -S /run/user/$uid/bus ]]
  sudo apt-get remove -y stream-kit > "$evidence/uninstaller.log" 2>&1
  installed=false
  [[ ! -e /opt/stream-kit/orchestrator/orchestrator ]]
  [[ $(as_owner sha256sum -- "$data" | cut -d ' ' -f 1) == "$hash_before" ]]
  data_preserved=true
  if sudo test -L "$start_link"; then
    echo 'The package left its automatic startup symlink after removal without a user session.' >&2
    exit 1
  fi
  systemd_uninstalled=true
  stage=complete
  exit 0
fi

stage=desktop_prerequisites
sudo systemctl stop "user@$uid.service"
display=:191
# The runner environment carries the runner account's XDG paths into new user
# managers. Supply the fixtures' desktop variables through native unit drop-ins.
# The installed start targets, executable and recovery policy remain authoritative.
for fixture_unit in "$service" pulseaudio.service; do
  dropin="$home/.config/systemd/user/$fixture_unit.d"
  as_owner install -d -m 700 "$dropin"
  as_owner tee "$dropin/90-virtual-desktop.conf" >/dev/null <<ENVIRONMENT
[Service]
Environment="DISPLAY=$display" "XDG_CONFIG_HOME=$home/.config" "XDG_RUNTIME_DIR=/run/user/$uid"
Environment="PULSE_SERVER=unix:/run/user/$uid/pulse/native"
UnsetEnvironment=CONFIGURATION_DIRECTORY
ENVIRONMENT
done
# Let the stock user service start PulseAudio with its own runtime directory.
# The virtual desktop has no physical output device for the renderer to open.
as_owner install -d -m 700 "$home/.config/pulse"
as_owner tee "$home/.config/pulse/default.pa" >/dev/null <<'PULSE'
.include /etc/pulse/default.pa
load-module module-null-sink sink_name=streamkit_fixture_output
set-default-sink streamkit_fixture_output
PULSE
as_owner Xvfb "$display" -screen 0 1280x720x24 -nolisten tcp > "$evidence/xvfb.log" 2>&1 &
display_pid=$!
for attempt in $(seq 1 25); do
  if as_owner env DISPLAY="$display" xdpyinfo >/dev/null 2>&1; then break; fi
  kill -0 "$display_pid"
  sleep 1
done
as_owner env DISPLAY="$display" xdpyinfo >/dev/null

ready() {
  user_service is-active --quiet "$service" &&
    curl -fsS --max-time 2 http://127.0.0.1:9000/api/v1/health |
      jq -e --arg prefix "${EXPECTED_RUNTIME_COMMIT:0:12}" '.data.version | contains($prefix)' >/dev/null &&
    curl -fsS --max-time 2 http://127.0.0.1:8080/config.js >/dev/null &&
    curl -fsS --max-time 2 http://127.0.0.1:47989/serverinfo | grep -q 'status_code="200"'
}
await_ready() {
  local prior=$1 pid=0
  for attempt in $(seq 1 40); do
    pid=$(user_service show --property=MainPID --value "$service" 2>/dev/null || true)
    if [[ $pid =~ ^[1-9][0-9]*$ && $pid != "$prior" ]] && ready; then
      [[ $(sudo readlink -f "/proc/$pid/exe") == /opt/stream-kit/orchestrator/orchestrator ]]
      echo "$pid"
      return
    fi
    sleep 2
  done
  user_service show --property=Result --property=ActiveState --property=SubState \
    --property=ExecMainStatus --property=ExecStartPre "$service" pulseaudio.service > "$evidence/unit-state.log" 2>&1
  sudo journalctl --quiet --no-pager --output=cat -n 30 \
    "_UID=$uid" _SYSTEMD_USER_UNIT=pulseaudio.service > "$evidence/test-audio-service.log" 2>&1
  return 1
}
stage=user_manager_start
if [[ ${STARTUP_CONFLICT:-false} == true ]]; then
  stage=startup_conflict
  node -e 'require("node:net").createServer().listen(9000, "127.0.0.1", () => console.log("ready"))' \
    > "$evidence/port-holder.log" 2>&1 &
  port_holder_pid=$!
  for attempt in $(seq 1 25); do
    if grep -qx ready "$evidence/port-holder.log"; then break; fi
    kill -0 "$port_holder_pid"
    sleep 0.2
  done
  grep -qx ready "$evidence/port-holder.log"
fi
sudo systemctl start "user@$uid.service"
if [[ ${STARTUP_CONFLICT:-false} == true ]]; then
  for attempt in $(seq 1 60); do
    user_service show --property=Result --property=NRestarts --property=ActiveState "$service" \
      > "$evidence/startup-conflict.ini"
    if grep -qx 'Result=start-limit-hit' "$evidence/startup-conflict.ini" ||
      grep -Eq '^NRestarts=([3-9]|[1-9][0-9]+)$' "$evidence/startup-conflict.ini"; then break; fi
    kill -0 "$port_holder_pid"
    sleep 1
  done
  kill "$port_holder_pid"
  wait "$port_holder_pid" || [[ $? == 143 ]]
  port_holder_pid=''
  sudo journalctl --quiet --no-pager --output=cat "_UID=$uid" _SYSTEMD_USER_UNIT="$service" \
    -g 'bind: address already in use' > "$evidence/startup-conflict-bind.log"
  startup_bind_failures=$(grep -Fc 'bind: address already in use' "$evidence/startup-conflict-bind.log" || true)
  [[ $startup_bind_failures -ge 3 ]]
  if grep -qx 'Result=start-limit-hit' "$evidence/startup-conflict.ini"; then
    echo 'The installed service exhausted its startup retries while the management port was temporarily occupied.' >&2
    exit 1
  fi
  grep -Eq '^NRestarts=([3-9]|[1-9][0-9]+)$' "$evidence/startup-conflict.ini"
fi
pid_before=$(await_ready 0)

stage=systemd_recovery
sudo kill -KILL "$pid_before"
pid_after=$(await_ready "$pid_before")

stage=uninstall
sudo apt-get remove -y stream-kit > "$evidence/uninstaller.log" 2>&1
installed=false
if user_service is-active --quiet "$service"; then
  echo 'The removed service is still active' >&2
  exit 1
fi
[[ ! -L $start_link && ! -e /opt/stream-kit/orchestrator/orchestrator ]]
systemd_uninstalled=true
[[ $(as_owner sha256sum -- "$data" | cut -d ' ' -f 1) == "$hash_before" ]]
data_preserved=true
stage=complete
