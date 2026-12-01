// A v1 caller of the native Acme Go SDK (surface-v2). Each line touches one labeled change.
package main

import (
	"context"
	"fmt"

	acme "example.com/acme"
)

func main() {
	ctx := context.Background()
	c := acme.NewClient()

	st := acme.StatusParamArchived                                                                                                          // T08
	page, _ := c.Widgets.List(ctx, &acme.WidgetsListParams{Limit: acme.Ptr(int64(10)), Status: &st, Q: acme.Ptr("x"), Offset: acme.Ptr(int64(5))}) // T05 T06 T07
	if page != nil && page.NextCursor != nil {                                                                                              // T35
		fmt.Println(*page.NextCursor)
	}
	for w, err := range c.Widgets.ListAutoPaging(ctx, nil) { // T05
		_, _ = w, err
		break
	}

	green := acme.NewWidgetColorComponentGreen                                                                                                 // T12
	w, _ := c.Widgets.Create(ctx, acme.NewWidget{Name: "n", Color: &green, Size: acme.Ptr(int64(1)), Description: acme.Ptr("d"), Tags: []string{"a"}}) // T11 T34 T37
	if w != nil {
		var created string = w.CreatedAt  // T19
		var price *int64 = w.Price        // T15
		var color *string = w.Color       // T38
		var desc *string = w.Description  // T16
		var legacy *string = w.LegacyCode // T14a
		_, _, _, _, _ = created, price, color, desc, legacy
		if w.State == acme.WidgetStateComponentDeleted { // T21
			fmt.Println("deleted")
		}
	}

	_, _ = c.Widgets.Get(ctx, "id", &acme.WidgetsGetParams{XRequestID: acme.Ptr("r")}) // T09
	_, _ = c.Widgets.Update(ctx, "id", &acme.WidgetUpdate{Description: acme.Ptr("d")}) // T31 T36
	_ = c.Widgets.Delete(ctx, "id")                                                    // T28

	var evs []acme.Event                         // T29
	evs, _ = c.WidgetsEvents.List(ctx, "id")     // T23
	for _, e := range evs {
		if d, err := e.AsDeletedEvent(); err == nil {
			_ = d
		}
	}

	m, _ := acme.NewPaymentMethodComponentFromBank(acme.Bank{Iban: "x"})                    // T22
	p, _ := c.Payments.Create(ctx, acme.NewPayment{Amount: 5, Currency: "EUR", Method: m}) // T25
	if p != nil {
		var amt int64 = p.Amount // T24
		_ = amt
	}

	u, _ := c.Users.Get(ctx, "u1") // T03 T27
	if u != nil {
		var lc *string = u.LegacyCode // T14b
		_ = lc
	}
	_, _ = c.Reports.Get(ctx)                           // T04
	_, _ = c.Legacy.Export(ctx)                         // T01
	_, _ = c.Notes.Create(ctx, acme.NewNote{Text: "t"}) // T40
}
