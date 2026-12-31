export function workspacePreparationDockerfile(workspace: string): string {
  return `RUN printf '%s\\n' \\
      '#!/bin/sh' \\
      'set -eu' \\
      'workspace=${workspace}' \\
      'profiles="$workspace/.browser-profiles"' \\
      'apps="$workspace/.desktop-apps"' \\
      'mkdir -p "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla" "$apps/local" "$HOME/.config" "$HOME/.cache"' \\
      'if ! chmod 0700 "$workspace" "$profiles" "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla" 2>/dev/null; then' \\
      '  for directory in "$workspace" "$profiles" "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla"; do' \\
      '    test -r "$directory" && test -w "$directory" && test -x "$directory"' \\
      '  done' \\
      'fi' \\
      'migrate_profile() {' \\
      '  source="$1"' \\
      '  target="$profiles/$2"' \\
      '  if [ -d "$source" ] && [ ! -L "$source" ] && [ -z "$(find "$target" -mindepth 1 -print -quit)" ]; then' \\
      '    cp -a "$source"/. "$target"/' \\
      '  fi' \\
      '  rm -rf "$source"' \\
      '  ln -s "$target" "$source"' \\
      '}' \\
      'migrate_profile "$HOME/.config/google-chrome" google-chrome' \\
      'migrate_profile "$HOME/.config/chromium" chromium' \\
      'migrate_profile "$HOME/.mozilla" mozilla' \\
      'migrate_app() {' \\
      '  source="$1"; target="$2"' \\
      '  if [ ! -e "$source" ] && [ ! -L "$source" ]; then return; fi' \\
      '  if [ -L "$source" ] && [ "$(readlink "$source")" = "$target" ]; then return; fi' \\
      '  mkdir -p "$(dirname "$target")"' \\
      '  if [ -d "$source" ] && [ ! -L "$source" ]; then' \\
      '    mkdir -p "$target"' \\
      '    if [ -z "$(find "$target" -mindepth 1 -print -quit)" ]; then cp -a "$source"/. "$target"/; fi' \\
      '  elif [ ! -e "$target" ] && [ ! -L "$target" ]; then cp -a "$source" "$target"; fi' \\
      '  rm -rf "$source"' \\
      '  ln -s "$target" "$source"' \\
      '}' \\
      'if [ -d "$HOME/.local/share/openbot-qute" ]; then' \\
      '  test ! -L "$HOME/.local" && test ! -L "$HOME/.local/share"' \\
      '  for source in "$HOME/.local/"* "$HOME/.local/".[!.]* "$HOME/.local/"..?*; do' \\
      '    name="\${source##*/}"' \\
      '    if [ "$name" = share ]; then' \\
      '      for entry in "$source/"* "$source/".[!.]* "$source/"..?*; do' \\
      '        child="\${entry##*/}"; if [ "$child" = openbot-qute ]; then continue; fi' \\
      '        migrate_app "$entry" "$apps/local/share/$child"' \\
      '      done' \\
      '    else migrate_app "$source" "$apps/local/$name"; fi' \\
      '  done' \\
      'else' \\
      'if [ -d "$HOME/.local" ] && [ ! -L "$HOME/.local" ] && [ -z "$(find "$apps/local" -mindepth 1 -print -quit)" ]; then' \\
      '  cp -a "$HOME/.local"/. "$apps/local"/' \\
      'fi' \\
      'rm -rf "$HOME/.local"' \\
      'ln -s "$apps/local" "$HOME/.local"' \\
      'fi' \\
      'container_start="$(cat /proc/sys/kernel/random/boot_id):$(sed "s/.*) //" /proc/1/stat | cut -d " " -f20)"' \\
      'prepared="$HOME/.cache/openmausbot-browser-locks"' \\
      'if [ "$(cat "$prepared" 2>/dev/null || true)" != "$container_start" ]; then' \\
      '  find "$profiles" \\( -name SingletonLock -o -name SingletonSocket -o -name SingletonCookie -o -name .parentlock -o -name lock -type l \\) -delete' \\
      '  printf "%s\\n" "$container_start" > "$prepared"' \\
      'fi' \\
      > /usr/local/bin/prepare-openmausbot-workspace.sh \\
    && chmod 0755 /usr/local/bin/prepare-openmausbot-workspace.sh`;
}
