# snippet-start:[widgets.list#minimal]
curl "$FAKECO_BASE_URL/widgets?per_page=25" -H "Authorization: Bearer $FAKECO_API_KEY"
# snippet-end:[widgets.list#minimal]
# snippet-start:[widgets.get#minimal]
curl "$FAKECO_BASE_URL/widgets/wid_123" -H "Authorization: Bearer $FAKECO_API_KEY"
# snippet-end:[widgets.get#minimal]
# snippet-start:[widgets.refund#minimal]
curl -X POST "$FAKECO_BASE_URL/widgets/wid_123/refunds" -H "Authorization: Bearer $FAKECO_API_KEY" -H "Content-Type: application/json" -d '{"amount":250}'
# snippet-end:[widgets.refund#minimal]
# snippet-start:[widgets.delete#minimal]
curl -X DELETE "$FAKECO_BASE_URL/widgets/wid_123" -H "Authorization: Bearer $FAKECO_API_KEY"
# snippet-end:[widgets.delete#minimal]
