fetch('https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc', {
  headers: {
    Authorization: 'Bearer sk_test_123'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
