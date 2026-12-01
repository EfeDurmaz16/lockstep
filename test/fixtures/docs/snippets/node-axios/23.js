import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/measurements',
  headers: {'Content-Type': 'application/json'},
  data: {
    value: 3.14,
    delta: -2,
    zero: 0,
    big: 15000000000
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
