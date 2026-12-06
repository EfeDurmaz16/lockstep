fetch('https://api.example.com/v1/files/a%20b.txt', {
  headers: {
    Authorization: 'Bearer sk_test_123'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
