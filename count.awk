inimp { if ($0 ~ /from[ \t]*["'][^"']+["'];?[ \t]*$/ || $0 ~ /^[ \t]*\}/) inimp = 0; next }
/^[ \t]*(import[ \t]|export[ \t]+(type[ \t]+)?(\{|\*))/ {
if ($0 !~ /from[ \t]*["'][^"']+["'];?[ \t]*$/ && $0 !~ /^[ \t]*import[ \t]*["']/ && $0 !~ /\}/) inimp = 1
next
}
/^[ \t]*($|\/\/|\/\*|\*)/ { next }
{ n++ }
END { print n + 0, FILENAME }
