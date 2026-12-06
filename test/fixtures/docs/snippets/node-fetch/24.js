fetch('https://api.example.com/v1/settings', {
  method: 'PUT',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/x-www-form-urlencoded'
  },
  body: new URLSearchParams({
    theme: 'dark',
    notify: 'true'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
