#!/bin/sh
exec wget -q -T 2 -O /dev/null http://127.0.0.1:5556/dex/healthz
