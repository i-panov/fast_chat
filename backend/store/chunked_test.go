package store

import "testing"

// chunked splits an IN list into bounded pages and yields nothing for an
// empty one.
func TestChunked(t *testing.T) {
	var sizes []int
	var total int
	for part := range chunked([]int{1, 2, 3, 4, 5}, 2) {
		sizes = append(sizes, len(part))
		total += len(part)
	}
	if total != 5 || len(sizes) != 3 || sizes[0] != 2 || sizes[2] != 1 {
		t.Fatalf("chunks = %v, want [2 2 1]", sizes)
	}

	for range chunked([]int{}, 2) {
		t.Fatal("an empty list produced a chunk")
	}

	// A zero size must not loop forever: it means "one chunk".
	count := 0
	for part := range chunked([]int{1, 2}, 0) {
		count += len(part)
	}
	if count != 2 {
		t.Fatalf("count = %d, want the whole list in one chunk", count)
	}
}
