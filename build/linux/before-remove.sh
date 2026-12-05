#!/bin/bash
# Updates keep the rule; on removal, run while the package's CLI is still present.
# fpm runs this as is, untemplated, so the path is spelled out: productName Brigadier, as /opt/${sanitizedProductName}.
case "$1" in
  remove|purge|0)
    getent passwd | while IFS=: read -r user _ _ _ _ home shell; do
      case "$shell" in */nologin|*/false|"") continue ;; esac
      [ -d "$home" ] && [ "$home" != / ] || continue
      # The login shell supplies the user's XDG_DATA_HOME, including nondefault locations.
      runuser --login "$user" --command '"/opt/Brigadier/resources/bin/brigadier" uninstall-cleanup' ||
        echo "Brigadier could not clean up files for $user; run brigadier uninstall-cleanup before removing the app." >&2
    done
    ;;
esac
