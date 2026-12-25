# Files, installs and downloads

> Read this file only if the task installs an APK or moves a file. If not, stop reading now, and do not read the
> other files in this folder.

**Install an APK with the CLI.** Run `node emuly.mjs install <phone> app.apk [-r] [-t] [-g] [-d]`.
Get the file with `curl -fsSL "$EMULY_BASE_URL/v1/cli" --create-dirs -o ~/.config/emuly/emuly.mjs`. It needs Node 22 and the
same key and base URL as the API. It checks the size and picks `/adb`, `/adb/upload` or the Apps
endpoint. It prints one line of JSON with `ok`, `route` and the adb output. Use the routes below
only when the CLI cannot run.

**Build and install again and again?** Run `node emuly.mjs dev <phone>` once
(`references/tasks/native-adb.md`). Your local `adb` then sees the phone, so `adb install -r app.apk`,
Gradle `installDebug` and Android Studio work with no upload through Emuly. On Android 11+, add
`--incremental`: the app opens before the last bytes arrive. adb falls back to a normal install when
the APK has no v4 signature.

A failed Apps or file-fetch request answers `{"error": "<code>", "message": "<text>"}`, the same
shape as every other `/v1` route. Show `message` to the user. Act on `error`.

Send files as `multipart/form-data`. The `args` field is the same JSON array, `timeout_s`
is optional, and `file0`, `file1`, … are the uploads. In args, `@file0` stands for the
first file. The runner picks a temporary path, uses it for one command, and deletes it.

- **Install:** `["install","-r","@file0"]` or `["install-multiple","-r","@file0","@file1"]`.
  The only install flags are `-r`, `-t`, `-g`, `-d` and `--abi`.
- **Push:** `["push","@file0","/sdcard/Download/x.txt"]`. The device path must be under
  `/sdcard/` or `/data/local/tmp/`, with no `..`.
- **Pull and bugreport:** `["pull","/sdcard/x.png"]` and `["bugreport"]` stream bytes with a
  `Content-Disposition` filename. Save them to a laptop path.

Limits: 4 MB of files on this route, 100 MB per pull or bugreport. A `@fileN` that was not
uploaded, or an uploaded file that args never references, is rejected before adb runs.

## Large files (over 4 MB, up to 16 MB)

The `/adb` route cannot take more than 4 MB: the host refuses a larger body with an HTML page.
Check the file size first. For a larger `install`, `install-multiple` or `push`, use two steps.
The PUT goes through GitHub's port proxy, which refuses one body over 16 MiB. So for more than
16 MiB in total, step 1 answers `413 upload_too_large` with the route to use:
an APK goes to the Apps endpoint with `?direct=1` (below), and a large push uses `file-fetches`.

1. `POST /v1/phones/<id>/adb/upload` with JSON
   `{"args":["push","@file0","/sdcard/Download/x.zip"],"files":[{"name":"x.zip","size":N,"sha256":"<hex>"}]}`.
   `size` is in bytes. `sha256` is the lowercase SHA-256 of the file. `timeout_s` is optional.
2. The answer has `url`, `method` and `headers`. Within 60 s, send `PUT <url>` with those
   headers and the bytes of file0, file1, … one after another as the body. Use
   `curl -X PUT -H "Authorization: …" -H "Content-Type: application/octet-stream" --data-binary @x.zip <url>`.

The answer is the usual `{exit_code, stdout, stderr}`. The ticket works once and only for those
args and files: for a retry, repeat step 1. `401 invalid_ticket` means the ticket expired or was
used. If step 1 returns `503 direct_upload_unavailable`, or the PUT cannot reach `app.github.dev`,
use the Apps endpoint below with `?direct=1` for an APK. That endpoint takes 4 MiB chunks.

## Download a public URL to the phone

The phone has no `curl` or `wget`. To put a public file on the phone, let the codespace
download it. The bytes do not pass through your machine or the 4 MB limit.

`POST /v1/phones/<id>/file-fetches` with JSON
`{"key":"<new uuid>","url":"https://...","dest":"/sdcard/Download/data.json"}`.
Optional: `"sha256":"<lowercase hex>"` (the push happens only if the file matches) and
`"overwrite":true` (without it, an existing `dest` is an error). The answer is `202` with an `id`.
Poll `GET /v1/phones/<id>/file-fetches/<id>` until `stage` is `done`, `failed` or `cancelled`.
The stages before that are `downloading`, `verifying` and `pushing`. A `done` fetch has `sha256`.
Stop a fetch with `POST /v1/phones/<id>/file-fetches/<id>/cancel` (not during `pushing`).

Rules:
- `url`: HTTPS on port 443, no `user:pass@`, no `#fragment`, at most 5 redirects. Every address
  must be public: localhost, private networks, link-local and cloud metadata addresses fail
  with `private_url`. No cookies or auth headers are sent, so a URL that needs a login fails.
- `dest`: a file path under `/sdcard/` or `/data/local/tmp/`, with only letters, digits,
  `.`, `_`, `-` and `/`. No `..`, and not a folder.
- Limits: 1 GiB, 10 minutes, one fetch at a time per phone, 6 starts a minute.
  A compressed (`Content-Encoding: gzip`) answer fails with `encoded_download`.
- A runner restart forgets fetches: `404 not_found` on a poll means start again with a new key.
- The same `key` with the same input returns the same fetch, so a retry is safe.

Error codes in `error_code`: `invalid_url`, `private_url`, `redirect_limit`, `download_failed`
(the message has the HTTP status), `too_large`, `encoded_download`, `timeout`,
`checksum_mismatch`, `dest_exists`, `storage_full`, `push_failed`, `operation_active`,
`rate_limit`. `503 runner_update_required` means an old runner: see below.

## Install an APK with the Apps endpoint (alternative)

Use this endpoint for an APK at a public HTTPS URL: the codespace downloads it. For a local APK,
use the CLI. Without the CLI, use the script at the end of this file, or `/adb/upload` (above) up to
16 MB. Every operation needs a fresh UUID in `key`.

**Straight to the phone:** create the upload with `POST /v1/phones/<id>/app-installs?direct=1`.
If the answer has `direct: {url, ticket, exp}`, send each chunk to
`PUT <direct.url>/app-installs/<operation-id>/content` with `Authorization: Emuly-Chunk <direct.ticket>`
and the same chunk headers as below. Send no `Origin` header. The ticket is valid for 10 min.
An upload over 16 MiB, or over the relay bytes left today, gets `direct` even without `?direct=1`.
If a direct chunk fails, ask for a fresh ticket once with `GET /v1/phones/<id>/app-installs/<operation-id>?direct=1`.
Check `bytesReceived` before retrying. If the retry fails, keep the upload open and send the remaining chunks to the Emuly URL below. Optionally include
`X-Emuly-Direct-Error: dns`, `timeout`, `refused`, `reset`, `tls` or `http_<status>` on the first one. Then call `complete` on Emuly.
**Daily relay limit:** each account may send 500 MB of APK chunks a day through the Emuly URL (the relay).
Direct chunks, URL installs and `emuly dev` do not count. Over the limit, the relay answers
`429 relay_quota_exceeded` with a `fix`; a create that cannot get a direct ticket is cancelled with the same answer.

**Daily relay count:** after 10 relay uploads a day, a create without `?direct=1` answers
`429 direct_upload_required` with the direct request in `fix` and `steps`. Send it at once; do not wait for the reset.
A direct upload that falls back to the Emuly URL counts too. After the 10, the create answers `relay.spent: true`.

**Switching from curl to the CLI?** Only cancel your own open upload if you are switching. For curl alone, keep using the same operation.
Then run `node emuly.mjs install <phone> app.apk`. It sends the APK through
`gh codespace ssh`, with no daily limit. It needs `gh` on this computer, signed in with the `codespace` scope to the
GitHub account that owns the phone. An explicit `GH_TOKEN` or `GITHUB_TOKEN` takes priority. Otherwise it tries saved accounts without switching the active one. If it says that
`gh` cannot do it, ask the user to run the `gh auth login` command that it prints. Do not run that command yourself.
Without `gh`, the Emuly URL still works up to the daily 500 MB.

- **Direct HTTPS URL:** body `{"source":"url","key":"<uuid>","url":"https://..."}`. Then poll
  `GET /v1/phones/<id>/app-installs/<operation-id>`.
- **Older version:** add `"allowDowngrade":true` to either body. It installs an older build and keeps the app data.
- **Local file:** add `?direct=1` to the create URL. Body `{"source":"upload","key":"<uuid>","filename":"app.apk","totalBytes":N,"sha256":"<hex>"}`.
  `sha256` (lowercase SHA-256 of the APK) is optional. The phone keeps up to 5 recently installed APKs within 1 GiB. If it has this one, the answer
  has `"cached": true` and a `hint`: skip the chunks and call `complete` at once.
  Send the chunks only if you need a fresh upload of the file.
  Send 4 MiB chunks to the `direct` URL (above). Only when that fails, send them to
  `PUT /v1/phones/<id>/app-installs/<operation-id>/content`. Each chunk
  needs `content-type: application/octet-stream`, `x-upload-offset` and `x-chunk-sha256`
  (lowercase SHA-256 of that chunk). Finish with
  `POST /v1/phones/<id>/app-installs/<operation-id>/complete`.

Poll the operation until its `stage` is `succeeded`, `failed`, `cancelled`, `expired` or `interrupted`.

The operation also has `serverUrls` after validation: local server URLs inside the APK, such as
`http://localhost:3000`. If it is not empty, follow `references/tasks/local-servers.md` before the
test. The adb `install` route does not scan the APK.

If an APK endpoint returns `503` with `runner_update_required`, the phone runner is old.
Send `POST /v1/phones/<id>/apps/update` and repeat it until it returns `{"status":"ready"}`, then retry.

Read the inventory with `GET /v1/phones/<id>/apps`. Open an app with
`POST /v1/phones/<id>/apps/open` and body `{"packageId":"com.example.app"}`. It finds the launcher
activity, so do not guess one for `am start -n` or use `monkey`. Add `"restart": true` to force-stop
the app first, or `"clear_data": true` to wipe its data first (like `pm clear`). The reply's
`foreground` names the activity now in front, so no `pidof` or screenshot check is needed.

## Chunked APK upload (no CLI)

Prefer `node emuly.mjs install`. Without the CLI, use this script for an APK of any size. It sends the
chunks straight to the phone (`?direct=1`). It sends a chunk through Emuly only when the direct path
fails: the path through Emuly is slower and has a daily limit. Do not write a shorter upload that skips the direct path.

The script sends no chunks when the answer has `"cached": true`. If an upload stops, it cancels the
install, so you can run it again. After `complete`, poll the operation
until its `stage` is `succeeded`, `failed`, `cancelled`, `expired` or `interrupted`.

This script works on Linux and macOS. On Windows, use the one in `references/machine/windows.md`:

~~~bash
file="$HOME/app.apk"
opkey=$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen | tr '[:upper:]' '[:lower:]')
total=$(wc -c < "$file" | tr -d ' ')
apksha=$( (sha256sum < "$file" 2>/dev/null || shasum -a 256 < "$file") | cut -d' ' -f1)
op=$(curl -sS -X POST "$base/v1/phones/$id/app-installs?direct=1" -H "$auth" -H "$skill" -H "content-type: application/json" \
  --data "{\"source\":\"upload\",\"key\":\"$opkey\",\"filename\":\"$(basename "$file")\",\"totalBytes\":$total,\"sha256\":\"$apksha\"}")
opid=$(printf '%s' "$op" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
# An error can name another install. Never send chunks to that one.
case "$op" in *'"error":"'*) opid="" ;; esac
readdirect() {
  direct=$(printf '%s' "$1" | sed -n 's/.*"direct":{"url":"\([^"]*\)".*/\1/p')
  ticket=$(printf '%s' "$1" | sed -n 's/.*"ticket":"\([^"]*\)".*/\1/p')
}
readdirect "$op"
doh=(); offset=0; why=()
[ -n "$direct" ] || why=(-H "x-emuly-direct-error: no_ticket")
[ -n "$opid" ] || { printf '%s\n' "$op"; offset=-1; total=-1; }
# The phone already has this APK: send no chunks.
case "$op" in *'"cached":true'*) offset=$total ;; esac
sendchunks() {
while [ "$offset" -lt "$total" ]; do
  chunk=$(mktemp); reply=$(mktemp)
  dd if="$file" of="$chunk" bs=4194304 skip=$((offset / 4194304)) count=1 2>/dev/null
  sha=$( (sha256sum < "$chunk" 2>/dev/null || shasum -a 256 < "$chunk") | cut -d' ' -f1)
  chunkheaders=(-H "content-type: application/octet-stream" -H "x-upload-offset: $offset" -H "x-chunk-sha256: $sha")
  sent=""; renewed=""; tries=0
  # Straight to the phone. It is safe to send the same chunk again.
  while [ -n "$direct" ] && [ -z "$sent" ]; do
    direct_http=$(curl -sSf "${doh[@]}" --connect-timeout 5 --max-time 120 -o "$reply" -w '%{http_code}' -X PUT "$direct/app-installs/$opid/content" \
      -H "Authorization: Emuly-Chunk $ticket" "${chunkheaders[@]}" --data-binary "@$chunk")
    code=$?
    # If the relay must take this chunk, tell Emuly why the direct path failed. The word holds no address.
    case "$code" in 6) word=dns ;; 7) word=refused ;; 22) word=http_$direct_http ;; 28) word=timeout ;; 35|51|60) word=tls ;; 52|55|56) word=reset ;; *) word=other ;; esac
    why=(-H "x-emuly-direct-error: $word")
    if [ "$code" = 0 ]; then sent=direct; why=()
    # 6: this network's DNS does not give the phone's address. Ask 1.1.1.1 for it.
    elif [ "$code" = 6 ] && [ "${#doh[@]}" = 0 ]; then doh=(--doh-url https://1.1.1.1/dns-query)
    elif [ -z "$renewed" ]; then
      renewed=1
      readdirect "$(curl -sS -H "$auth" -H "$skill" "$base/v1/phones/$id/app-installs/$opid?direct=1")"
    else
      direct=""
      case "$op" in *'"spent":true'*) echo "The relay uploads for today are used. Next time run: node emuly.mjs install $id <apk>. It can send through gh." ;; esac
    fi
  done
  # Last choice: through Emuly. This counts toward the daily relay limit.
  while [ -z "$sent" ] && [ "$tries" -lt 3 ]; do
    [ "$tries" = 0 ] || sleep 3
    tries=$((tries + 1))
    http=$(curl -sS -o "$reply" -w '%{http_code}' -X PUT "$base/v1/phones/$id/app-installs/$opid/content" \
      -H "$auth" -H "$skill" "${why[@]}" "${chunkheaders[@]}" --data-binary "@$chunk")
    case "$http" in 2*) sent=relay; why=() ;; *) cat "$reply"; grep -q relay_quota_exceeded "$reply" && break ;; esac
  done
  size=$(wc -c < "$chunk" | tr -d ' ')
  rm -f "$chunk" "$reply"
  [ -n "$sent" ] || break
  offset=$((offset + size))
  echo "sent $offset of $total bytes ($sent)"
done
}
complete() { curl -sS -X POST "$base/v1/phones/$id/app-installs/$opid/complete" -H "$auth" -H "$skill"; }
if [ -n "$opid" ]; then
  sendchunks
  if [ "$offset" = "$total" ]; then
    result=$(complete)
    # The phone removed its copy after the create: send the chunks after all.
    case "$result" in *cache_missing*) offset=0; sendchunks; result=$(complete) ;; esac
    printf '%s\n' "$result"
    curl -sS -H "$auth" -H "$skill" "$base/v1/phones/$id/app-installs/$opid"
  else
    # The upload stopped. Cancel it, so the next install can start.
    curl -sS -X POST "$base/v1/phones/$id/app-installs/$opid/cancel" -H "$auth" -H "$skill"
  fi
fi
~~~
