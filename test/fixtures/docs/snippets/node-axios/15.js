import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/tokens',
  headers: {'Content-Type': 'application/x-www-form-urlencoded'},
  data: new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'read write'
  })
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
