#!/usr/bin/env bash
set -euo pipefail

# Run in a disposable Ubuntu environment with sudo and a desktop browser for PDF checks.
old_package="$(realpath -- "$1")"
new_package="$(realpath -- "$2")"
dpkg --compare-versions "$(dpkg-deb -f "$old_package" Version)" lt "$(dpkg-deb -f "$new_package" Version)"
temp="$(mktemp -d)"
server_pid=''
cleanup(){
	if [[ -n "$server_pid" ]]; then
		kill "$server_pid" 2>/dev/null || true
		wait "$server_pid" 2>/dev/null || true
	fi
	rm -rf -- "$temp"
}
trap cleanup EXIT

# Keep smoke test data separate from installed files and all real user data.
export XDG_DATA_HOME="$temp/xdg data"
unset JOBDESK_DATA
export JOBDESK_PORT=5199
export JOBDESK_TEST_URL="http://127.0.0.1:$JOBDESK_PORT"
export JOBDESK_TEST_DIR="$temp"

sudo apt-get install -y --no-install-recommends "$old_package"
desktop-file-validate /usr/share/applications/jobdesk.desktop
jobdesk --help | sed -n '/数据目录/p'
jobdesk demo
jobdesk check
test -f "$XDG_DATA_HOME/jobdesk/events.jsonl"
cp -- "$XDG_DATA_HOME/jobdesk/events.jsonl" "$temp/original-events.jsonl"

# A package upgrade replaces binaries only. User data remains exactly as saved.
sudo apt-get install -y --no-install-recommends "$new_package"
cmp "$temp/original-events.jsonl" "$XDG_DATA_HOME/jobdesk/events.jsonl"
jobdesk serve > "$temp/server.log" 2>&1 &
server_pid=$!
for attempt in {1..40}; do
	if curl -fsS "$JOBDESK_TEST_URL/api/ping" >/dev/null 2>&1; then
		break
	fi
	sleep 0.25
done
curl -fsS "$JOBDESK_TEST_URL/api/ping" >/dev/null || { cat "$temp/server.log"; exit 1; }

# Verify the desktop command invokes the user's browser opener with the local URL.
mkdir "$temp/bin"
cat > "$temp/bin/xdg-open" <<'EOF'
#!/bin/sh
printf '%s\n' "$1" > "$JOBDESK_TEST_DIR/browser-url"
EOF
chmod +x "$temp/bin/xdg-open"
PATH="$temp/bin:$PATH" jobdesk
for attempt in {1..20}; do
	if [[ -s "$temp/browser-url" ]]; then break; fi
	sleep 0.1
done
test "$(cat "$temp/browser-url")" = "$JOBDESK_TEST_URL"

# Confirm static assets, Chinese PDF export and its actual text layer.
curl -fsS "$JOBDESK_TEST_URL/" -o "$temp/index.html"
grep -q '/_vue/assets/' "$temp/index.html" # v3.4.4 起根路径由统一 Vue 外壳提供。
curl -fsS "$JOBDESK_TEST_URL/board" -o /dev/null
curl -fsS "$JOBDESK_TEST_URL/today?embedded=1" -o "$temp/embedded.html"
grep -q '/app.js' "$temp/embedded.html" # 嵌入外壳的旧版页面仍加载 app.js。
curl -fsS "$JOBDESK_TEST_URL/app.js" -o /dev/null
if [[ "${JOBDESK_TEST_PDF:-1}" == 1 ]]; then
	node --input-type=module <<'EOF'
import assert from 'node:assert/strict';
const url=process.env.JOBDESK_TEST_URL+'/api/resume/export'; // Use the installed server.
const document={personal:{name:'中文简历验证'}}; // Require extractable Chinese text.
for(const format of ['pdf','check']){
	const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({document,format})}); // Exercise the real printer.
	assert.equal(response.status,200,response.ok?undefined:await response.text()); // Surface browser errors.
	if(format==='pdf') assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0,5).toString(),'%PDF-'); // Confirm actual PDF output.
	else assert.match((await response.json()).text,/中文简历验证/); // Verify the text layer.
}
EOF
fi

# Export data, then restore it into an isolated second installation directory.
curl -fsS "$JOBDESK_TEST_URL/api/bundle" -o "$temp/jobdesk-data.zip"
kill "$server_pid"
wait "$server_pid" || true
server_pid=''
JOBDESK_DATA="$temp/imported" jobdesk serve > "$temp/import.log" 2>&1 &
server_pid=$!
node --input-type=module <<'EOF'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
const base=process.env.JOBDESK_TEST_URL; // Reuse the port after the first server exits.
const temp=process.env.JOBDESK_TEST_DIR; // Use only temporary test data.
let ready=false; // Wait for the second server to accept connections.
for(let attempt=0;attempt<40&&!ready;attempt++){
	ready=await fetch(base+'/api/ping').then((response)=>response.ok,()=>false); // Probe the installed server.
	if(!ready) await delay(250); // Leave time for startup.
}
assert(ready,'Import server failed to start'); // Fail with a clear cause.
const data=(await readFile(temp+'/jobdesk-data.zip')).toString('base64'); // Send the normal data bundle.
const response=await fetch(base+'/api/bundle/restore',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({data})}); // Use the same API as Settings.
assert.equal(response.status,200,response.ok?undefined:await response.text()); // Verify successful import.
assert.deepEqual(await readFile(temp+'/imported/events.jsonl'),await readFile(temp+'/original-events.jsonl')); // Imported applications match.
EOF
kill "$server_pid"
wait "$server_pid" || true
server_pid=''
sudo dpkg --purge jobdesk
cmp "$temp/original-events.jsonl" "$XDG_DATA_HOME/jobdesk/events.jsonl"
test ! -e /usr/bin/jobdesk
