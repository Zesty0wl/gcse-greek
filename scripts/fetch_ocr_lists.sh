#!/bin/sh
# Download OCR's GCSE Classical Greek (J292) Defined Vocabulary List spreadsheets into source/.
# They are © OCR, so they aren't in this repository. The checksums are the exact files the word lists,
# data/vocab.json and the tests were built from; a different file stops the script.
set -eu
cd "$(dirname "$0")/.."
mkdir -p source

fetch() {
  file="$1"; sum="$2"
  if [ -f "source/$file" ] && echo "$sum  source/$file" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "source/$file is already here"
    return
  fi
  curl -fsSL --retry 3 -o "source/$file.part" "https://www.ocr.org.uk/Images/$file"
  if ! echo "$sum  source/$file.part" | shasum -a 256 -c - >/dev/null 2>&1; then
    rm -f "source/$file.part"
    echo "OCR's $file has changed since this project was built from it; import the new list through the admin page instead." >&2
    exit 1
  fi
  mv "source/$file.part" "source/$file"
  echo "Downloaded source/$file"
}

# Exams up to summer 2027.
fetch gcse_class_greek_dvl_rvl_v1.5.xlsx 29b9e8e6f2a369cdb8162356e525486de443e3d1e385f4c2014aa896936ac65f
# Exams from summer 2028 (OCR numbered it 1.4).
fetch gcse_class_greek_dvl_rvl_v1.4.xlsx 0b7c3a0778a90608ed633dff7883dd207cee907c0cc81b9874aae2a24f97577a
