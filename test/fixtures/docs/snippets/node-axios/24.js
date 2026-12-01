import axios from 'axios';

const options = {
  method: 'PUT',
  url: 'https://api.example.com/v1/settings',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/x-www-form-urlencoded'},
  data: new URLSearchParams({
    theme: 'dark',
    notify: 'true'
  })
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
