import json
import urllib.request


class FormoClient:
    def __init__(self, api_key, session=None):
        self.api_key = api_key
        self.base = "https://api.formo.test"
        self.session = session

    def fetch_url(self, url, params=None, method=None):
        req = urllib.request.Request(self.base + url, data=params)
        req.get_method = lambda: method
        return json.loads(urllib.request.urlopen(req).read())

    def create_conditions(self, offset, limit, order_by):
        args = {'offset': offset, 'limit': limit, 'orderby': order_by}
        return {k: v for k, v in args.items() if v}

    def get_user(self):
        return self.fetch_url('/user', method='GET')

    def get_forms(self, offset=None, limit=None, order_by=None):
        params = self.create_conditions(offset, limit, order_by)
        return self.fetch_url('/user/forms', params, 'GET')

    def get_history(self, action=None, date=None):
        params = {'action': action, 'date': date}
        return self.fetch_url('/user/history', params, 'GET')

    def logout_user(self):
        return self.fetch_url('/user/logout', method='GET')

    def get_form(self, formID):
        return self.fetch_url('/form/' + formID, method='GET')

    def get_form_questions(self, formID):
        return self.fetch_url("/form/%s/questions" % formID, method='GET')

    def create_form_webhook(self, formID, webhookURL):
        params = {'webhookURL': webhookURL}
        return self.fetch_url('/form/{}/webhooks'.format(formID), params, 'POST')

    def delete_form(self, formID):
        return self.session.delete(f"{self.base}/form/{formID}")

    def search(self, path):
        # The path is whatever the caller passed in another variable; unreadable.
        target = path.strip()
        return self.fetch_url(target, method='GET')
