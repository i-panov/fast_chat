package calls

import "testing"

func TestLiveKitAPIURL(t *testing.T) {
	cases := map[string]struct {
		in      string
		want    string
		wantErr bool
	}{
		"ws becomes http":       {in: "ws://localhost:7880", want: "http://localhost:7880"},
		"wss becomes https":     {in: "wss://livekit.example.com", want: "https://livekit.example.com"},
		"path is dropped":       {in: "wss://livekit.example.com/livekit", want: "https://livekit.example.com"},
		"query is dropped":      {in: "wss://livekit.example.com?token=x", want: "https://livekit.example.com"},
		"https is not a ws url": {in: "https://livekit.example.com", wantErr: true},
		"no host":               {in: "wss://", wantErr: true},
		"garbage":               {in: "://", wantErr: true},
	}

	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			got, err := liveKitAPIURL(c.in)
			if c.wantErr {
				if err == nil {
					t.Fatalf("expected an error, got %q", got)
				}

				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
		})
	}
}
