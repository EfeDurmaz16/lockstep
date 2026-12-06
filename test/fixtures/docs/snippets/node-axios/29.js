import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/flags',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    enabled: true,
    archived: false,
    deleted_at: null
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
