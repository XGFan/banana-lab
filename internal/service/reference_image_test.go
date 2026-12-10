package service

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"strings"
	"testing"

	"banana-lab/internal/service/adapter"
)

func TestUpstreamImageDataURL_convertsGIFToPNG(t *testing.T) {
	frame := image.NewPaletted(image.Rect(0, 0, 2, 2), color.Palette{color.Black, color.White})
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, &gif.GIF{Image: []*image.Paletted{frame, frame}, Delay: []int{10, 10}}); err != nil {
		t.Fatalf("encode gif: %v", err)
	}

	url, err := upstreamImageDataURL("image/gif", buf.Bytes())
	if err != nil {
		t.Fatalf("upstreamImageDataURL: %v", err)
	}
	mime, data, err := adapter.DecodeDataURL(url)
	if err != nil {
		t.Fatalf("decode data url: %v", err)
	}
	if mime != "image/png" {
		t.Fatalf("mime: want image/png, got %s", mime)
	}
	if _, err := png.Decode(bytes.NewReader(data)); err != nil {
		t.Fatalf("payload is not a png: %v", err)
	}
}

func TestUpstreamImageDataURL_keepsOtherTypes(t *testing.T) {
	url, err := upstreamImageDataURL("image/jpeg", []byte{0xFF, 0xD8, 0xFF})
	if err != nil {
		t.Fatalf("upstreamImageDataURL: %v", err)
	}
	if !strings.HasPrefix(url, "data:image/jpeg;base64,") {
		t.Fatalf("unexpected data url: %s", url)
	}
}
