package store

import "iter"

// chunked yields consecutive slices of ids of at most size elements.
//
// SQLite bounds the number of variables in one statement, so every IN list in
// this package has to be split somewhere; the helper keeps those loops to one
// header instead of repeating the index arithmetic.
func chunked[T any](ids []T, size int) iter.Seq[[]T] {
	return func(yield func([]T) bool) {
		if size <= 0 {
			size = len(ids)
		}
		if size == 0 {
			return
		}

		for start := 0; start < len(ids); start += size {
			if !yield(ids[start:min(start+size, len(ids))]) {
				return
			}
		}
	}
}
