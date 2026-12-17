#!/bin/bash
src=$1
dest=/archive/$2
if [ -f "$dest" ]; then
  cmp -s "$src" "$dest"
  exit $?
fi
cp "$src" "$dest.tmp.$$" && mv "$dest.tmp.$$" "$dest"
