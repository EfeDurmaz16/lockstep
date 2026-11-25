# Reference

## History

### `elevenlabs.history.list`

`GET /v1/history`

Get generated items

**Parameters:**

- `page_size`
- `start_after_history_item_id`
- `voice_id`
- `model_id`
- `date_before_unix`
- `date_after_unix`
- `sort_direction`
- `search`
- `source`

### `elevenlabs.history.get`

`GET /v1/history/{history_item_id}`

Get history item

**Parameters:**

- `history_item_id` (required)

### `elevenlabs.history.delete`

`DELETE /v1/history/{history_item_id}`

Delete history item

**Parameters:**

