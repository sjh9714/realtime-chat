package com.realtime.chat.config.service;

import com.realtime.chat.config.WebSocketAuthInterceptor;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.simp.config.*;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.web.socket.*;
import org.springframework.web.socket.config.annotation.*;
import org.springframework.web.socket.handler.WebSocketHandlerDecorator;

@Configuration
@Profile("service")
@EnableWebSocketMessageBroker
@RequiredArgsConstructor
public class ServiceWebSocketConfig implements WebSocketMessageBrokerConfigurer {
  private final WebSocketAuthInterceptor authentication;
  private final ServiceSocketAccess access;
  @Value("${chat.allowed-origins}") private String[] origins;

  @Override public void configureMessageBroker(MessageBrokerRegistry registry) {
    registry.enableSimpleBroker("/topic", "/queue");
    registry.setApplicationDestinationPrefixes("/app");
    registry.setUserDestinationPrefix("/user");
    registry.setPreservePublishOrder(true);
  }
  @Override public void registerStompEndpoints(StompEndpointRegistry registry) { registry.addEndpoint("/ws").setAllowedOrigins(origins); }
  @Override public void configureClientInboundChannel(ChannelRegistration registration) {
    registration.interceptors(authentication, new ChannelInterceptor() {
      @Override public Message<?> preSend(Message<?> message, MessageChannel channel) { access.authorizeInbound(message); return message; }
    });
  }
  @Override public void configureClientOutboundChannel(ChannelRegistration registration) { registration.interceptors(access.outbound()); }
  @Override public void configureWebSocketTransport(WebSocketTransportRegistration registration) {
    registration.addDecoratorFactory(handler -> new WebSocketHandlerDecorator(handler) {
      @Override public void afterConnectionEstablished(WebSocketSession session) throws Exception { access.opened(session); super.afterConnectionEstablished(session); }
      @Override public void afterConnectionClosed(WebSocketSession session, CloseStatus status) throws Exception { access.closed(session.getId()); super.afterConnectionClosed(session, status); }
    });
  }
}
