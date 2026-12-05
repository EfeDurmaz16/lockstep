# snippet-start:[widgets.list#minimal]
fakeco widgets list --per-page 25
# snippet-end:[widgets.list#minimal]
# snippet-start:[widgets.get#minimal]
fakeco widgets get wid_123
# snippet-end:[widgets.get#minimal]
# snippet-start:[widgets.refund#minimal]
fakeco widgets refund wid_123 --amount 250 --yes
# snippet-end:[widgets.refund#minimal]
# snippet-start:[widgets.delete#minimal]
fakeco widgets delete wid_123 --yes
# snippet-end:[widgets.delete#minimal]
