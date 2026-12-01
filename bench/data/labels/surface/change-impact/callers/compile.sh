#!/bin/bash
# Relabel surface-v2 of compile-breaks.json. Copy callers/ into RELABEL_DIR, generate the 40 single kits
# and acme-v1 into RELABEL_DIR/kits/<id> with the head build, make RELABEL_DIR/runs, then run this per kit.
# acme-v1 must print 0 0 0 (the callers compile clean against v1).
# usage: compile.sh <kit>  prints: kit ts py go error counts
K=$1; B=${RELABEL_DIR:?scratch dir holding kits/ and callers/}; W=${LOCKSTEP_REPO:?repo root}; PYTHON=${RELABEL_PYTHON:?python with httpx and pydantic}
MOD=$(sed -n 's/^module //p' $B/kits/$K/go/go.mod)
D=$B/compile/ts/$K; mkdir -p $D
sed "s#__KIT__#$B/kits/$K#" $B/callers/ts/caller.ts > $D/caller.ts
cat > $D/tsconfig.json <<EOM
{ "compilerOptions": { "strict": true, "noEmit": true, "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler",
  "allowImportingTsExtensions": true, "lib": ["ES2022", "DOM", "DOM.Iterable"], "skipLibCheck": true, "types": [] },
  "files": ["caller.ts"] }
EOM
(cd $D && $W/node_modules/.bin/tsc -p tsconfig.json > $B/runs/ts-$K.txt 2>&1)
TS=$(grep -c 'error TS' $B/runs/ts-$K.txt)
D=$B/compile/py/$K; mkdir -p $D; cp $B/callers/py/caller.py $D/
cat > $D/pyrightconfig.json <<EOM
{ "include": ["caller.py"], "extraPaths": ["$B/kits/$K/src"], "typeCheckingMode": "standard", "pythonVersion": "3.9" }
EOM
(cd $D && $W/node_modules/.bin/pyright --pythonpath $PYTHON -p pyrightconfig.json > $B/runs/py-$K.txt 2>&1)
PY=$(grep -c ' - error:' $B/runs/py-$K.txt)
D=$B/compile/go/$K; mkdir -p $D; cp $B/callers/go/main.go $D/
cat > $D/go.mod <<EOM
module example.com/caller

go 1.24

require $MOD v0.0.0

replace $MOD => $B/kits/$K/go
EOM
(cd $D && GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local go build -gcflags=-e -o /dev/null . > $B/runs/go-$K.txt 2>&1)
GO=$(grep -c 'main\.go:[0-9]*:[0-9]*:' $B/runs/go-$K.txt)
echo "$K $TS $PY $GO"
