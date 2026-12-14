
#!/bin/sh

CONF=/etc/config/qpkg.conf
PKG=BitwardenBackup
ROOT="$(/sbin/getcfg "$PKG" Install_Path -f "$CONF")"
[ -n "$ROOT" ] || exit 1
PID_FILE="$ROOT/bitwarden-backup.pid"
NODE_BIN="$ROOT/bin/node"
APP="$ROOT/app"
export BWB_DATA_DIR=/etc/config/BitwardenBackup
export BWB_QNAP_MODE=1
export BWB_PORT=19885
umask 077
ulimit -c 0

watchdog_cron()
{
    CRON_FILE=/etc/config/crontab
    CRON_JOB='35 * * * * /etc/init.d/BitwardenBackup.sh watchdog # BitwardenBackup-Watchdog'
    [ -r "$CRON_FILE" ] || return 1
    COUNT="$(grep -c ' # BitwardenBackup-Watchdog$' "$CRON_FILE")"
    if [ "$1" = register ] && [ "$COUNT" = 1 ] && grep -Fqx "$CRON_JOB" "$CRON_FILE"; then
        crontab "$CRON_FILE"
        return $?
    fi
    [ "$1" != remove ] || [ "$COUNT" != 0 ] || return 0
    CRON_TEMP="$(mktemp /etc/config/bwb-watchdog-cron.XXXXXX)" || return 1
    awk '!/ # BitwardenBackup-Watchdog$/' "$CRON_FILE" > "$CRON_TEMP" || { rm -f "$CRON_TEMP"; return 1; }
    if [ "$1" = register ]; then
        printf '%s\n' "$CRON_JOB" >> "$CRON_TEMP" || { rm -f "$CRON_TEMP"; return 1; }
    fi
    chmod 644 "$CRON_TEMP"
    mv "$CRON_TEMP" "$CRON_FILE" || { rm -f "$CRON_TEMP"; return 1; }
    crontab "$CRON_FILE"
}

owns_pid()
{
    case "$1" in ''|*[!0-9]*|0|1) return 1 ;; esac
    [ -r "/proc/$1/cmdline" ] &&
        tr '\000' '\n' < "/proc/$1/cmdline" 2>/dev/null | grep -Fxq "$APP/src/server.js"
}

health_check()
{
    "$NODE_BIN" -e 'const req=require("node:http").get("http://127.0.0.1:19885/health",r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{const j=JSON.parse(b);process.exit(r.statusCode===200&&j.ok&&j.version===process.argv[1]?0:1)}catch{process.exit(1)}})});req.on("error",()=>process.exit(1));req.setTimeout(1000,()=>req.destroy());' "$EXPECTED_VERSION"
}

register_desktop_tasks()
{
    /sbin/setcfg "$PKG" Task_Info '/BitwardenBackup/api/qts-tasks?view=qts' -f "$CONF" &&
        /sbin/setcfg "$PKG" Task_Method GET -f "$CONF"
}

start_service()
{
    [ "$(/sbin/getcfg "$PKG" Enable -u -d FALSE -f "$CONF")" = TRUE ] || return 1
    [ -x "$NODE_BIN" ] && [ -f "$APP/src/server.js" ] || return 1
    mkdir -p "$BWB_DATA_DIR" "$ROOT/log" || return 1
    chmod 700 "$BWB_DATA_DIR" "$ROOT/log" || return 1
    watchdog_cron register || return 1
    EXPECTED_VERSION="$("$NODE_BIN" -p 'require(process.argv[1]).version' "$APP/package.json")" || return 1
    PID="$(cat "$PID_FILE" 2>/dev/null)"
    if owns_pid "$PID"; then
        if health_check; then
            register_desktop_tasks || echo 'QTS background task registration failed.' >> "$ROOT/log/service.log"
            return 0
        fi
        stop_service || return 1
    fi
    "$NODE_BIN" "$APP/src/server.js" > "$ROOT/log/service.log" 2>&1 &
    PID=$!
    printf '%s\n' "$PID" > "$PID_FILE" || { kill "$PID"; return 1; }
    COUNT=0
    while [ "$COUNT" -lt 10 ]; do
        kill -0 "$PID" 2>/dev/null || break
        if owns_pid "$PID" && health_check; then
            register_desktop_tasks || echo 'QTS background task registration failed.' >> "$ROOT/log/service.log"
            return 0
        fi
        sleep 1
        COUNT=$((COUNT + 1))
    done
    stop_service
    return 1
}

stop_service()
{
    PID="$(cat "$PID_FILE" 2>/dev/null)"
    if owns_pid "$PID"; then
        kill "$PID" 2>/dev/null
        COUNT=0
        while owns_pid "$PID" && [ "$COUNT" -lt 10 ]; do
            sleep 1
            COUNT=$((COUNT + 1))
        done
        if owns_pid "$PID"; then kill -9 "$PID" 2>/dev/null; fi
    fi
    rm -f "$PID_FILE"
}

case "$1" in
    start) start_service ;;
    stop) stop_service ;;
    restart) stop_service && start_service ;;
    watchdog) "$NODE_BIN" "$APP/src/watchdog.js" ;;
    remove) watchdog_cron remove ;;
    *) echo "Usage: $0 {start|stop|restart|watchdog|remove}"; exit 1 ;;
esac
