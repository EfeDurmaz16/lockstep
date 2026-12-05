package runtime

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The constants fixture must equal Lockstep's kitConstants of the Harbor
// example for the Go target. testdata/harbor.constants.json is written by
// `node scripts/pr6/kit-constants.mjs go --out <it>` from the built Lockstep,
// and test/runtime-drift.test.ts fails when it is stale. Decoding it strictly
// also proves every KitConstants field has a home in Constants.
func TestFixtureEqualsHarborConstants(t *testing.T) {
	data, err := os.ReadFile("testdata/harbor.constants.json")
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var want Constants
	if err := dec.Decode(&want); err != nil {
		t.Fatalf("kitConstants does not fit Constants: %v", err)
	}
	if !reflect.DeepEqual(want, KitConstants) {
		gotJSON, _ := json.MarshalIndent(KitConstants, "", " ")
		wantJSON, _ := json.MarshalIndent(want, "", " ")
		t.Fatalf("constants.go differs from kitConstants(Harbor):\nfixture: %s\nkitConstants: %s", gotJSON, wantJSON)
	}
}

// The runtime contract a kit receives equals runtime/contract.json, with
// the slug resolved in the key prefix.
func TestFixtureContractEqualsContractFile(t *testing.T) {
	data, err := os.ReadFile("../../../contract.json")
	if err != nil {
		t.Skip("runtime/contract.json is not here")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var want Contract
	if err := dec.Decode(&want); err != nil {
		t.Fatal(err)
	}
	want.Idempotency.KeyPrefix = strings.Replace(want.Idempotency.KeyPrefix, "<slug>", KitConstants.Slug, 1)
	if !reflect.DeepEqual(want, KitConstants.Contract) {
		t.Fatal("constants.go carries a contract that differs from runtime/contract.json")
	}
}

// No file but constants.go names the fixture's API.
func TestNoKitValuesOutsideConstants(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || name == "constants.go" {
			continue
		}
		text, _ := os.ReadFile(name)
		for _, word := range []string{"harbor", "Harbor", "HARBOR", "8788", "${"} {
			if strings.Contains(string(text), word) {
				t.Errorf("%s spells %q, a kit value or a template interpolation", name, word)
			}
		}
	}
}
