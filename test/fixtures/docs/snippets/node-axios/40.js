import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/profiles',
  headers: {Authorization: 'Bearer sk_test_123', 'Content-Type': 'application/json'},
  data: {
    handle: 'ada',
    age: 36,
    admin: false,
    score: 0.5,
    tags: ['math', 'poetry'],
    address: {
      city: 'London',
      zip: 'W1'
    },
    bio: '',
    spouse: null,
    langs: [{
      code: 'en'
    }],
    rank: -1
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
