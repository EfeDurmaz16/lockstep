fetch('https://api.example.com/v1/me', {
  headers: {
    Authorization: 'Basic dXNlcjpwYXNz'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
