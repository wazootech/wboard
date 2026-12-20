!/^[ \t]*$/ && !/^[ \t]*(\/\/|\/\*|\*|import )/ && !/^\} from / { n++ }
END { print FILENAME, n }
