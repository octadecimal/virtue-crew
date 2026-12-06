package com.virtuecrew.app;

import android.content.MutableContextWrapper;
import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

@CapacitorPlugin(name = "NativeGoogle")
public class NativeGooglePlugin extends Plugin {
    private CancellationSignal inFlight;

    @PluginMethod
    public void getCredential(PluginCall call) {
        String clientId = call.getString("clientId");
        String nonce = call.getString("nonce");
        if (clientId == null || !clientId.matches("[a-zA-Z0-9_-]+\\.apps\\.googleusercontent\\.com")
            || nonce == null || !nonce.matches("[A-Za-z0-9_-]{43}")) {
            call.reject("Google sign-in is currently unavailable.");
            return;
        }
        getActivity().runOnUiThread(() -> requestGoogleCredential(call, clientId, nonce));
    }

    private void requestGoogleCredential(PluginCall call, String clientId, String nonce) {
        if (inFlight != null) {
            call.reject("Google sign-in is already open.");
            return;
        }
        inFlight = new CancellationSignal();
        GetCredentialRequest request = new GetCredentialRequest.Builder()
            .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).setNonce(nonce).build())
            .build();
        CredentialManager.create(getActivity()).getCredentialAsync(new MutableContextWrapper(getActivity()),
            request, inFlight, ContextCompat.getMainExecutor(getActivity()),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse result) {
                    inFlight = null;
                    Credential credential = result.getCredential();
                    if (credential instanceof CustomCredential
                        && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                        try {
                            String idToken = GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken();
                            call.resolve(new JSObject().put("credential", idToken));
                            return;
                        } catch (Exception ignored) {
                            // The provider did not return a usable Google credential.
                        }
                    }
                    call.reject("Google could not verify the selected account. Try again.");
                }

                @Override
                public void onError(GetCredentialException error) {
                    inFlight = null;
                    if (error instanceof GetCredentialCancellationException) {
                        call.reject("Google sign-in was canceled.", "CANCELED");
                    } else {
                        call.reject("Google sign-in could not open. Check Google Play services and try again.");
                    }
                }
            });
    }

    @PluginMethod
    public void clearState(PluginCall call) {
        CredentialManager.create(getActivity()).clearCredentialStateAsync(new ClearCredentialStateRequest(), null,
            ContextCompat.getMainExecutor(getActivity()), new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override
                public void onResult(Void result) {
                    call.resolve();
                }

                @Override
                public void onError(ClearCredentialException error) {
                    call.reject("Could not clear Google sign-in state.");
                }
            });
    }

    @Override
    protected void handleOnDestroy() {
        if (inFlight != null) inFlight.cancel();
        super.handleOnDestroy();
    }
}
