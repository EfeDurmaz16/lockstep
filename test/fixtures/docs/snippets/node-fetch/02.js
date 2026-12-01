fetch('https://api.example.com/v1/customers?limit=10&starting_after=cus_1', {
  headers: {
    Accept: 'application/json',
    Authorization: 'Bearer sk_test_123'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
