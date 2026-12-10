package service

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image/gif"
	"image/png"
)

// upstreamImageDataURL encodes a reference image as a data URL for the
// upstream request. Generated GIFs are re-encoded as PNG (first frame), since
// upstream image inputs accept png, jpeg and webp but not gif.
func upstreamImageDataURL(mime string, data []byte) (string, error) {
	if mime == "image/gif" {
		img, err := gif.Decode(bytes.NewReader(data))
		if err != nil {
			return "", fmt.Errorf("decode gif reference: %w", err)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			return "", fmt.Errorf("encode gif reference as png: %w", err)
		}
		mime, data = "image/png", buf.Bytes()
	}
	return fmt.Sprintf("data:%s;base64,%s", mime, base64.StdEncoding.EncodeToString(data)), nil
}
