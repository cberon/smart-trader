# Torn API Key Error Codes

All api.torn.com endpoints use the following error codes as default values:

0 => Unknown error : Unhandled error, should not occur.
1 => Key is empty : Private key is empty in current request.
2 => Incorrect Key : Private key is wrong/incorrect format.
3 => Wrong type : Requesting an incorrect basic type.
4 => Wrong fields : Requesting incorrect selection fields.
5 => Too many requests : Requests are blocked for a small period of time because of too many requests per user (max 100 per minute).
6 => Incorrect ID : Wrong ID value.
7 => Incorrect ID-entity relation : A requested selection is private (For example, personal data of another user / faction).
8 => IP block : Current IP is banned for a small period of time because of abuse.
9 => API disabled : Api system is currently disabled.
10 => Key owner is in federal jail : Current key can't be used because owner is in federal jail.
11 => Key change error : You can only change your API key once every 60 seconds.
12 => Key read error : Error reading key from Database.
13 => The key is temporarily disabled due to owner inactivity : The key owner hasn't been online for more than 7 days.
14 => Daily read limit reached : Too many records have been pulled today by this user from our cloud services.
15 => Temporary error : An error code specifically for testing purposes that has no dedicated meaning.
16 => Access level of this key is not high enough : A selection is being called of which this key does not have permission to access.
17 => Backend error occurred, please try again.
18 => API key has been paused by the owner.
19 => Must be migrated to crimes 2.0.
20 => Race not yet finished.
21 => Incorrect category : Wrong cat value.
22 => This selection is only available in API v1.
23 => This selection is only available in API v2.
24 => Closed temporarily.

Example JSON response format:
{
  "error": {
    "code": 2,
    "error": "Incorrect key"
  }
}

You should not rely solely on the HTTP response code to determine an error. Verify the response received matches expected fields to ensure a fail-closed approach. Ensure appropriate console logging of errors and comments to assist in debugging. Requests should not be made unless an API key has been provided in the correct format (16 alphanumeric characters). Error codes 2, 10 and 13 are permanent errors, and no further requests should be sent without manual prompting by the user to retry with this key. Error 5 indicates a rate limit breach, which is a maximum of 100 per minute but this limit may be shared by other scripts - the quota for this rate limit has fixed windows, resetting at 0 seconds each minute.
