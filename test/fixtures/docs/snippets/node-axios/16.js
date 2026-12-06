import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/forms',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/x-www-form-urlencoded'},
  data: new URLSearchParams({
    expr: 'a&b=c+d',
    name: 'x'
  })
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
