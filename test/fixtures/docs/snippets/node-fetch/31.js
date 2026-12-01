fetch('https://api.example.com/v1/health?verbose=1', {
  method: 'HEAD'
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
