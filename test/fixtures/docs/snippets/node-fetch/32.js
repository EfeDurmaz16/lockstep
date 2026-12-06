fetch('https://api.example.com/v1/webhooks', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    url: 'https://hooks.example.com/x?a=1&b=2',
    html: '</script><b>hi</b>'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
