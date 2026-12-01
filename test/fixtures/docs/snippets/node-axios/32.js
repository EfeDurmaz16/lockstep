import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/webhooks',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    url: 'https://hooks.example.com/x?a=1&b=2',
    html: '</script><b>hi</b>'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
