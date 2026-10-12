package com.realtime.chat.config;

import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Configuration;
import org.springframework.messaging.simp.config.ChannelRegistration;
import org.springframework.messaging.simp.config.MessageBrokerRegistry;
import org.springframework.web.socket.config.annotation.EnableWebSocketMessageBroker;
import org.springframework.web.socket.config.annotation.StompEndpointRegistry;
import org.springframework.web.socket.config.annotation.WebSocketMessageBrokerConfigurer;

@Configuration
@EnableWebSocketMessageBroker
@RequiredArgsConstructor
@org.springframework.context.annotation.Profile("!service")
public class WebSocketConfig implements WebSocketMessageBrokerConfigurer {

  private final WebSocketAuthInterceptor webSocketAuthInterceptor;
  private final WebSocketAuthorizationInterceptor webSocketAuthorizationInterceptor;
  private final RateLimitInterceptor rateLimitInterceptor;
  private final ObjectProvider<E2eHandshakeInstanceInterceptor> e2eInstanceInterceptor;

  @Value("${chat.allowed-origins}")
  private String[] allowedOrigins;

  @Override
  public void configureMessageBroker(MessageBrokerRegistry registry) {
    // 클라이언트가 구독하는 prefix (서버 → 클라이언트)
    registry.enableSimpleBroker("/topic", "/queue");
    registry.setUserDestinationPrefix("/user");
    // 클라이언트가 메시지를 보내는 prefix (클라이언트 → 서버)
    registry.setApplicationDestinationPrefixes("/app");
  }

  @Override
  public void registerStompEndpoints(StompEndpointRegistry registry) {
    var endpoint = registry.addEndpoint("/ws").setAllowedOrigins(allowedOrigins);
    e2eInstanceInterceptor.ifAvailable(endpoint::addInterceptors);
  }

  @Override
  public void configureClientInboundChannel(ChannelRegistration registration) {
    // STOMP CONNECT 인증 → SUBSCRIBE 인가 → SEND rate limiting
    registration.interceptors(
        webSocketAuthInterceptor, webSocketAuthorizationInterceptor, rateLimitInterceptor);
  }
}
