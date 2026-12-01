fetch('https://api.example.com/v1/documents/doc_1', {
  method: 'PATCH',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'If-Match': '"etag-1"',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    title: 'New'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
